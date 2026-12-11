#!/usr/bin/env bash
# Clabe402 · GPU propia en AWS (EC2 g6e.xlarge, NVIDIA L40S 48 GB) sirviendo vLLM.
#
#   ./infra/aws-gpu/gpu.sh crear              # una sola vez: rol, firewall, IP fija, instancia
#   ./infra/aws-gpu/gpu.sh prender            # enciende y espera a que el modelo responda
#   ./infra/aws-gpu/gpu.sh apagar             # detiene (deja de cobrar GPU; el disco sí cobra)
#   ./infra/aws-gpu/gpu.sh estado             # estado, URL, modelo y salud
#   ./infra/aws-gpu/gpu.sh modelo <hf-id> [VAR=valor ...]   # cambia de modelo y reinicia vLLM
#   ./infra/aws-gpu/gpu.sh config             # muestra la configuración de vLLM guardada en SSM
#   ./infra/aws-gpu/gpu.sh logs [n]           # últimas n líneas del log de vLLM
#   ./infra/aws-gpu/gpu.sh gateway            # imprime las variables para .env.production
#   ./infra/aws-gpu/gpu.sh s3-subir           # copia los pesos a S3 para arrancar rápido (instancia prendida)
#   ./infra/aws-gpu/gpu.sh disco <MB/s>       # cambia el throughput del disco gp3 (125 base, 625 tope de la g6e.xlarge)
#   ./infra/aws-gpu/gpu.sh actualizar         # pasa a la instancia start-vllm.sh y el auto-apagado nuevos
#   ./infra/aws-gpu/gpu.sh ajustar K=v ...    # cambia la config sin tocar el modelo (p. ej. IDLE_MINUTES=10)
#   ./infra/aws-gpu/gpu.sh medir              # prende desde detenida y mide cada fase del arranque en frío
#   ./infra/aws-gpu/gpu.sh destruir           # borra instancia e IP (pide confirmación)
#
# Variables: AWS_PROFILE (alexis; se ignora en CloudShell), AWS_REGION (us-east-2), GPU_INSTANCE_TYPE (g6e.xlarge),
#            GPU_DISK_GB (200), GPU_NAME (refillmx-gpu).
set -euo pipefail

# En CloudShell (o con credenciales en el entorno) no se usa perfil.
if [ -z "${AWS_EXECUTION_ENV:-}" ] && [ -z "${AWS_ACCESS_KEY_ID:-}" ]; then export AWS_PROFILE="${AWS_PROFILE:-alexis}"; fi
export AWS_REGION="${AWS_REGION:-us-east-2}"
export AWS_PAGER=""
NAME="${GPU_NAME:-refillmx-gpu}"
TYPE="${GPU_INSTANCE_TYPE:-g6e.xlarge}"
DISK_GB="${GPU_DISK_GB:-200}"
PREFIX="/refillmx/$NAME"
DIR="$(cd "$(dirname "$0")" && pwd)"
for bin in aws jq curl openssl; do command -v "$bin" >/dev/null || { echo "Falta '$bin' en tu PATH" >&2; exit 1; }; done

# Se guarda en SSM ($PREFIX/config) y la instancia la lee con `source` en cada arranque de vLLM.
DEFAULT_CONFIG=$(cat <<'CONF'
MODEL=Qwen/Qwen3.6-35B-A3B-FP8
SERVED_MODEL_NAME=Qwen/Qwen3.6-35B-A3B-FP8
MAX_MODEL_LEN=16384
MAX_NUM_SEQS=64
GPU_MEMORY_UTILIZATION=0.92
TOOL_CALL_PARSER=qwen3_coder
REASONING_PARSER=qwen3
DEFAULT_CHAT_TEMPLATE_KWARGS='{"enable_thinking":false}'
EXTRA_ARGS='--cudagraph-capture-sizes 1 2 4 8 16 32 64'
LIMIT_MM_PER_PROMPT='{"image":4}'
VLLM_IMAGE=vllm/vllm-openai:v0.34.0
IDLE_MINUTES=10
MIN_TOKENS=500
MODEL_CACHE=nvme
MODEL_S3_URI=
CONF
)

say() { printf '\033[1m%s\033[0m\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

instance_id() {
  aws ec2 describe-instances \
    --filters "Name=tag:Name,Values=$NAME" "Name=instance-state-name,Values=pending,running,stopping,stopped" \
    --query 'Reservations[].Instances[].InstanceId' --output text
}
need_instance() { local id; id=$(instance_id); [ -n "$id" ] || die "No existe '$NAME'. Corre primero: $0 crear"; echo "$id"; }
host() { param host; }
param() { aws ssm get-parameter --with-decryption --name "$PREFIX/$1" --query Parameter.Value --output text; }
config_value() { param config | sed -n "s/^$1=//p"; }

run_remote() {  # run_remote "<comando>" [segundos] → imprime la salida (vía SSM, sin SSH)
  local id cmd_id status limit="${2:-120}"
  id=$(need_instance)
  cmd_id=$(aws ssm send-command --instance-ids "$id" --document-name AWS-RunShellScript \
    --parameters "$(jq -cn --arg c "$1" --arg t "$limit" '{commands:[$c],executionTimeout:[$t]}')" \
    --query Command.CommandId --output text)
  for _ in $(seq 1 $((limit / 2))); do
    sleep 2
    status=$(aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" --query Status --output text 2>/dev/null || echo Pending)
    case "$status" in Pending|InProgress|Delayed) continue ;; esac
    aws ssm get-command-invocation --command-id "$cmd_id" --instance-id "$id" --query StandardOutputContent --output text
    [ "$status" = Success ] || die "Comando remoto: $status"
    return
  done
  die "El comando remoto no terminó a tiempo"
}

health() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$(host)/health" || true; }

cmd_crear() {
  [ -z "$(instance_id)" ] || die "Ya existe '$NAME' ($(instance_id)). Usa prender/apagar."
  local account; account=$(aws sts get-caller-identity --query Account --output text)
  say "Cuenta $account · región $AWS_REGION · $TYPE · disco ${DISK_GB} GB"

  say "1/6 Parámetros en SSM ($PREFIX/*)"
  if ! aws ssm get-parameter --name "$PREFIX/api-key" >/dev/null 2>&1; then
    aws ssm put-parameter --name "$PREFIX/api-key" --type SecureString \
      --value "vllm-$(openssl rand -hex 24)" >/dev/null
  fi
  aws ssm get-parameter --name "$PREFIX/config" >/dev/null 2>&1 || \
    aws ssm put-parameter --name "$PREFIX/config" --type String --value "$DEFAULT_CONFIG" >/dev/null

  say "2/6 Rol IAM (solo lee $PREFIX/* y permite Session Manager)"
  local role="$NAME-role"
  if ! aws iam get-role --role-name "$role" >/dev/null 2>&1; then
    aws iam create-role --role-name "$role" --assume-role-policy-document \
      '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
    aws iam attach-role-policy --role-name "$role" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
    aws iam put-role-policy --role-name "$role" --policy-name read-config --policy-document \
      "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"ssm:GetParameter\"],\"Resource\":\"arn:aws:ssm:$AWS_REGION:$account:parameter$PREFIX/*\"}]}"
    aws iam create-instance-profile --instance-profile-name "$role" >/dev/null
    aws iam add-role-to-instance-profile --instance-profile-name "$role" --role-name "$role"
    sleep 10  # IAM tarda en propagar
  fi

  say "3/6 Firewall (solo 80/443; sin SSH)"
  local vpc sg
  vpc=$(aws ec2 describe-vpcs --filters Name=is-default,Values=true --query 'Vpcs[0].VpcId' --output text)
  sg=$(aws ec2 describe-security-groups --filters "Name=group-name,Values=$NAME" "Name=vpc-id,Values=$vpc" --query 'SecurityGroups[0].GroupId' --output text)
  if [ "$sg" = "None" ]; then
    sg=$(aws ec2 create-security-group --group-name "$NAME" --description "Clabe402 vLLM HTTPS" --vpc-id "$vpc" --query GroupId --output text)
    for port in 80 443; do
      aws ec2 authorize-security-group-ingress --group-id "$sg" --protocol tcp --port "$port" --cidr 0.0.0.0/0 >/dev/null
    done
  fi

  say "4/6 IP fija (Elastic IP) → URL estable aunque apagues y prendas"
  local alloc ip
  alloc=$(aws ec2 describe-addresses --filters "Name=tag:Name,Values=$NAME" --query 'Addresses[0].AllocationId' --output text)
  if [ "$alloc" = "None" ]; then
    alloc=$(aws ec2 allocate-address --domain vpc \
      --tag-specifications "ResourceType=elastic-ip,Tags=[{Key=Name,Value=$NAME}]" --query AllocationId --output text)
  fi
  ip=$(aws ec2 describe-addresses --allocation-ids "$alloc" --query 'Addresses[0].PublicIp' --output text)
  aws ssm put-parameter --name "$PREFIX/host" --type String --overwrite --value "${ip//./-}.sslip.io" >/dev/null
  echo "  https://${ip//./-}.sslip.io" >&2

  say "    AMI Deep Learning Base (NVIDIA driver + Docker, Ubuntu 24.04)"
  local ami
  ami=$(aws ssm get-parameter --name /aws/service/deeplearning/ami/x86_64/base-oss-nvidia-driver-gpu-ubuntu-24.04/latest/ami-id --query Parameter.Value --output text)
  echo "  $ami" >&2

  say "5/6 Instancia $TYPE"
  local userdata id
  userdata=$(mktemp)
  sed -e "s|__REGION__|$AWS_REGION|" -e "s|__PARAM_PREFIX__|$PREFIX|" "$DIR/user-data.sh" > "$userdata"
  # Las L40S se agotan seguido: si una zona no tiene capacidad, prueba la siguiente.
  local subnet zone err
  id=""
  for subnet in ${GPU_SUBNET_ID:-$(aws ec2 describe-subnets --filters Name=default-for-az,Values=true "Name=vpc-id,Values=$vpc" --query 'Subnets[].SubnetId' --output text)}; do
    zone=$(aws ec2 describe-subnets --subnet-ids "$subnet" --query 'Subnets[0].AvailabilityZone' --output text)
    if id=$(aws ec2 run-instances --image-id "$ami" --instance-type "$TYPE" --subnet-id "$subnet" \
      --iam-instance-profile "Name=$role" --security-group-ids "$sg" \
      --instance-initiated-shutdown-behavior stop \
      --metadata-options HttpTokens=required,HttpEndpoint=enabled \
      --block-device-mappings "[{\"DeviceName\":\"/dev/sda1\",\"Ebs\":{\"VolumeSize\":$DISK_GB,\"VolumeType\":\"gp3\",\"DeleteOnTermination\":true}}]" \
      --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=$NAME},{Key=project,Value=refillmx}]" \
        "ResourceType=volume,Tags=[{Key=Name,Value=$NAME},{Key=project,Value=refillmx}]" \
      --user-data "file://$userdata" --query 'Instances[0].InstanceId' --output text 2>/tmp/refillmx-run.err); then
      echo "  $zone: $id" >&2; break
    fi
    err=$(cat /tmp/refillmx-run.err); id=""
    case "$err" in *InsufficientInstanceCapacity*) echo "  $zone: sin capacidad, probando otra zona" >&2 ;; *) rm -f "$userdata"; die "$err" ;; esac
  done
  [ -n "$id" ] || { rm -f "$userdata"; die "Ninguna zona de $AWS_REGION tiene $TYPE libre ahora. Reintenta en unos minutos."; }
  rm -f "$userdata"
  aws ec2 wait instance-running --instance-ids "$id"

  say "6/6 Asociando la IP fija"
  aws ec2 associate-address --instance-id "$id" --allocation-id "$alloc" >/dev/null

  say "Listo. La primera vez tarda ~10-15 min (imagen de vLLM ~10 GB + pesos ~35 GB)."
  echo "URL:   https://$(host)/v1"
  echo "Sigue: $0 prender   (espera a que responda)"
}

cmd_prender() {
  local id; id=$(need_instance)
  say "Encendiendo $id ($TYPE)…"
  aws ec2 start-instances --instance-ids "$id" >/dev/null
  aws ec2 wait instance-running --instance-ids "$id"
  local start=$SECONDS code
  while :; do
    code=$(health)
    [ "$code" = 200 ] && break
    [ $((SECONDS - start)) -gt 1800 ] && die "vLLM no respondió en 30 min. Revisa: $0 logs"
    printf '\r  esperando a vLLM… %ss (HTTP %s)   ' $((SECONDS - start)) "${code:-000}" >&2
    sleep 10
  done
  printf '\n' >&2
  say "Arriba en $((SECONDS - start)) s → https://$(host)/v1"
  say "Se apaga sola tras $(config_value IDLE_MINUTES) min sin uso real. Para apagar ya: $0 apagar"
}

cmd_apagar() {
  local id; id=$(need_instance)
  aws ec2 stop-instances --instance-ids "$id" >/dev/null
  say "Deteniendo $id. La GPU deja de cobrar; el disco (~USD $((DISK_GB * 8 / 100))/mes) y la IP (~USD 3.6/mes) siguen."
}

cmd_estado() {
  local id state
  id=$(need_instance)
  state=$(aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].State.Name' --output text)
  echo "Instancia: $id ($TYPE) · $state"
  echo "URL:       https://$(host)/v1"
  echo "Modelo:    $(config_value MODEL)"
  if [ "$state" = running ]; then echo "Salud:     HTTP $(health)"; fi
}

cmd_modelo() {
  [ $# -ge 1 ] || die "Uso: $0 modelo <org/modelo-de-hugging-face> [MAX_MODEL_LEN=… EXTRA_ARGS=… …]"
  local model="$1"; shift
  local cfg; cfg=$(param config)
  set_var() { cfg=$(printf '%s\n' "$cfg" | grep -v "^$1=" ; printf '%s=%q' "$1" "$2"); }
  set_var MODEL "$model"
  set_var SERVED_MODEL_NAME "$model"
  set_var MODEL_S3_URI ""   # los pesos en S3 eran del modelo anterior; vuelve a correr s3-subir
  for kv in "$@"; do set_var "${kv%%=*}" "${kv#*=}"; done
  aws ssm put-parameter --name "$PREFIX/config" --type String --overwrite --value "$cfg" >/dev/null
  say "Config guardada:"; printf '%s\n' "$cfg"
  local id state
  id=$(need_instance)
  state=$(aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].State.Name' --output text)
  if [ "$state" = running ]; then
    run_remote "systemctl restart refillmx-vllm" >/dev/null
    say "vLLM reiniciando con $model (descarga los pesos la primera vez). Sigue el avance con: $0 logs"
  else
    say "La instancia está $state: usará $model la próxima vez que la prendas."
  fi
  say "Recuerda: en el gateway UPSTREAM_MODEL_ID=$model (y redeploy)."
}

cmd_config() { param config; }
cmd_logs() { run_remote "journalctl -u refillmx-vllm --no-pager -n ${1:-60} -o cat"; }

cmd_gateway() {
  echo "UPSTREAM_LLM_BASE_URL=https://$(host)/v1"
  echo "UPSTREAM_LLM_API_KEY=$(param api-key)"
  echo "UPSTREAM_MODEL_ID=$(config_value SERVED_MODEL_NAME)"
  echo "UPSTREAM_TIMEOUT_MS=180000"
  # Runtime facts inyectados al modelo (domain/identity.ts): ajústalos si cambias de instancia/tipo.
  echo "INFERENCE_PROVIDER=AWS EC2"
  echo "GPU_MODEL=NVIDIA L40S 48 GB"
  echo "GPU_AWS_REGION=$AWS_REGION"
  echo "UPSTREAM_VISION_ENABLED=$([ -n "$(config_value LIMIT_MM_PER_PROMPT)" ] && echo 1 || echo 0)"
}

instance_state() { aws ec2 describe-instances --instance-ids "$1" --query 'Reservations[0].Instances[0].State.Name' --output text; }

cmd_s3_subir() {
  local id account bucket model dir dest role="$NAME-role"
  id=$(need_instance)
  [ "$(instance_state "$id")" = running ] || die "Prende la instancia primero: $0 prender"
  account=$(aws sts get-caller-identity --query Account --output text)
  bucket="${MODEL_BUCKET:-refillmx-modelos-$account-$AWS_REGION}"
  model=$(config_value MODEL)
  dest="s3://$bucket/$model"
  say "1/4 Bucket privado $bucket (misma región: sin costo de transferencia a la GPU)"
  if ! aws s3api head-bucket --bucket "$bucket" 2>/dev/null; then
    aws s3api create-bucket --bucket "$bucket" --create-bucket-configuration "LocationConstraint=$AWS_REGION" >/dev/null
    aws s3api put-public-access-block --bucket "$bucket" --public-access-block-configuration \
      BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
  fi
  say "2/4 Permisos del rol: leer el bucket siempre, escribir solo durante la subida"
  aws iam put-role-policy --role-name "$role" --policy-name read-models --policy-document \
    "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"s3:GetObject\",\"s3:ListBucket\"],\"Resource\":[\"arn:aws:s3:::$bucket\",\"arn:aws:s3:::$bucket/*\"]}]}"
  aws iam put-role-policy --role-name "$role" --policy-name write-models-temp --policy-document \
    "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Action\":[\"s3:PutObject\",\"s3:AbortMultipartUpload\"],\"Resource\":\"arn:aws:s3:::$bucket/*\"}]}"
  sleep 10  # IAM tarda en propagar
  say "3/4 Bajando $model de Hugging Face al NVMe y copiándolo a $dest (~5-8 min)"
  dir="/opt/dlami/nvme/export/$model"
  run_remote "set -e; mkdir -p '$dir'
    image=\$(sed -n 's/^VLLM_IMAGE=//p' /etc/refillmx/vllm.conf); image=\${image:-vllm/vllm-openai:v0.34.0}
    docker run --rm -v /opt/dlami/nvme/export:/export --entrypoint hf \"\$image\" download '$model' --local-dir '/export/$model' >/dev/null
    aws s3 sync '$dir' '$dest' --exclude '.cache/*' --only-show-errors
    aws s3 ls '$dest/' --summarize --human-readable | tail -2" 1800 || { aws iam delete-role-policy --role-name "$role" --policy-name write-models-temp; die "La subida falló"; }
  aws iam delete-role-policy --role-name "$role" --policy-name write-models-temp
  say "4/4 Config: MODEL_S3_URI=$dest"
  local cfg; cfg=$(param config | grep -v '^MODEL_S3_URI='; printf 'MODEL_S3_URI=%s' "$dest")
  aws ssm put-parameter --name "$PREFIX/config" --type String --overwrite --value "$cfg" >/dev/null
  say "Listo. Si la instancia es de antes de este cambio, corre '$0 actualizar' y luego reinicia vLLM o apágala."
  say "Al cambiar de modelo con '$0 modelo' se borra MODEL_S3_URI; vuelve a correr s3-subir para ese modelo."
}

cmd_disco() {
  [ $# -eq 1 ] || die "Uso: $0 disco <MB/s>   (125 = base sin costo; 625 = tope de ráfaga de la g6e.xlarge; ~USD 0.04 por MB/s extra al mes)"
  local id vol
  id=$(need_instance)
  vol=$(aws ec2 describe-instances --instance-ids "$id" --query 'Reservations[0].Instances[0].BlockDeviceMappings[0].Ebs.VolumeId' --output text)
  aws ec2 modify-volume --volume-id "$vol" --throughput "$1" >/dev/null
  say "Disco $vol → $1 MB/s. AWS permite un cambio cada 6 h; mientras se optimiza puede leer más lento, hazlo con horas de anticipación."
}

embedded() {  # embedded <bloque> → el contenido de un archivo o unidad que user-data.sh escribe, en base64
  awk -v start="$1" '$0 == start {f=1; next} f && /^(SH|UNIT)$/ {exit} f' "$DIR/user-data.sh" | base64 | tr -d '\n'
}

cmd_actualizar() {
  local body idle timer
  body=$(embedded "cat > /opt/refillmx/start-vllm.sh <<'SH'")
  idle=$(embedded "cat > /opt/refillmx/idle-check.sh <<'SH'")
  timer=$(embedded "cat > /etc/systemd/system/refillmx-idle.timer <<'UNIT'")
  [ -n "$body" ] && [ -n "$idle" ] && [ -n "$timer" ] || die "No encontré start-vllm.sh, idle-check.sh o el timer dentro de user-data.sh"
  run_remote "echo '$body' | base64 -d > /opt/refillmx/start-vllm.sh && chmod 700 /opt/refillmx/start-vllm.sh \
    && echo '$idle' | base64 -d > /opt/refillmx/idle-check.sh && chmod 700 /opt/refillmx/idle-check.sh \
    && echo '$timer' | base64 -d > /etc/systemd/system/refillmx-idle.timer \
    && systemctl daemon-reload && systemctl restart refillmx-idle.timer && echo ok" >/dev/null
  say "start-vllm.sh, idle-check.sh y su timer actualizados. El auto-apagado nuevo ya corre; start-vllm.sh se usa en el próximo arranque de vLLM."
}

# Cambia variables de la config en SSM sin tocar el modelo (por ejemplo IDLE_MINUTES=10 MIN_TOKENS=500).
cmd_ajustar() {
  [ $# -ge 1 ] || die "Uso: $0 ajustar CLAVE=valor [CLAVE=valor …]   (por ejemplo IDLE_MINUTES=10 MIN_TOKENS=500)"
  local cfg kv key; cfg=$(param config)
  for kv in "$@"; do
    key="${kv%%=*}"
    [[ "$kv" == *=* && "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]] || die "Formato: CLAVE=valor ($kv)"
    case "$key" in MODEL|SERVED_MODEL_NAME|MODEL_S3_URI) die "$key se cambia con: $0 modelo …" ;; esac
    cfg=$(printf '%s\n' "$cfg" | grep -v "^$key="; printf '%s=%q' "$key" "${kv#*=}")
  done
  aws ssm put-parameter --name "$PREFIX/config" --type String --overwrite --value "$cfg" >/dev/null
  say "Config guardada:"; printf '%s\n' "$cfg"
  say "Se lee en el próximo arranque de vLLM; el auto-apagado la lee en su siguiente revisión (cada minuto)."
}

cmd_medir() {
  local id key model t0 t_run t_ssm t_health t_tok
  id=$(need_instance)
  [ "$(instance_state "$id")" = stopped ] || die "Para medir un arranque en frío la instancia debe estar detenida: $0 apagar"
  key=$(param api-key); model=$(config_value SERVED_MODEL_NAME)
  now() { date +%s; }
  t0=$(now); aws ec2 start-instances --instance-ids "$id" >/dev/null
  aws ec2 wait instance-running --instance-ids "$id"; t_run=$(now)
  until [ "$(aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$id" --query 'InstanceInformationList[0].PingStatus' --output text 2>/dev/null)" = Online ]; do sleep 2; done; t_ssm=$(now)
  until [ "$(health)" = 200 ]; do sleep 2; done; t_health=$(now)
  curl -s "https://$(host)/v1/chat/completions" -H "Authorization: Bearer $key" -H 'Content-Type: application/json' \
    -d "$(jq -cn --arg m "$model" '{model:$m,messages:[{role:"user",content:"Hola"}],max_tokens:1}')" >/dev/null; t_tok=$(now)
  echo "start-instances → running        $((t_run - t0)) s"
  echo "running → agente SSM (≈ SO)      $((t_ssm - t_run)) s"
  echo "SO → /health 200                 $((t_health - t_ssm)) s   (contenedor + pesos + motor)"
  echo "/health → primer token           $((t_tok - t_health)) s"
  echo "TOTAL                            $((t_tok - t0)) s"
  echo "--- adentro (vLLM) ---"
  run_remote "journalctl -u refillmx-vllm -b --no-pager -o cat | grep -E 'Loading weights took|Model loading took|torch.compile takes|Graph capturing finished|init engine|Starting vLLM API server' | tail -12"
  say "La GPU quedó prendida (se apaga sola tras $(config_value IDLE_MINUTES) min sin uso). Para apagar ya: $0 apagar"
}

cmd_destruir() {
  local id; id=$(instance_id)
  read -r -p "Esto BORRA la instancia ${id:-(ninguna)}, su disco con los pesos y la IP fija. Escribe '$NAME' para seguir: " ok
  [ "$ok" = "$NAME" ] || die "Cancelado"
  if [ -n "$id" ]; then aws ec2 terminate-instances --instance-ids "$id" >/dev/null; aws ec2 wait instance-terminated --instance-ids "$id"; fi
  local alloc; alloc=$(aws ec2 describe-addresses --filters "Name=tag:Name,Values=$NAME" --query 'Addresses[0].AllocationId' --output text)
  [ "$alloc" = "None" ] || aws ec2 release-address --allocation-id "$alloc"
  say "Borrado. Quedan el rol IAM, el security group y los parámetros $PREFIX/* (no cuestan)."
}

sub="${1:-}"; shift || true
case "$sub" in
  crear|prender|apagar|estado|modelo|config|logs|gateway|destruir|disco|actualizar|ajustar|medir) "cmd_$sub" "$@" ;;
  s3-subir) cmd_s3_subir "$@" ;;
  *) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
