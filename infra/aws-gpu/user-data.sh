#!/bin/bash
# Clabe402 · arranque de la instancia GPU (EC2 g6e + AMI Deep Learning Base de AWS).
# Cloud-init lo ejecuta una sola vez, al crear la instancia. Deja instalados:
#   - refillmx-vllm.service : vLLM en Docker, lee su configuración de SSM en cada arranque
#   - refillmx-caddy.service: HTTPS automático (Let's Encrypt) en https://<ip-con-guiones>.sslip.io
#   - refillmx-idle.timer   : apaga la instancia si nadie la usa (cuida los créditos)
# Nada de esto guarda la llave en disco del AMI ni en el user-data: vive en SSM Parameter Store.
set -euxo pipefail
exec > >(tee -a /var/log/refillmx-bootstrap.log) 2>&1

REGION="__REGION__"
PARAM_PREFIX="__PARAM_PREFIX__"

mkdir -p /opt/refillmx/{hf,vllm-cache,flashinfer-cache,caddy-data,caddy-config} /var/lib/refillmx /etc/refillmx
cat > /etc/refillmx/aws.env <<ENV
AWS_REGION=$REGION
PARAM_PREFIX=$PARAM_PREFIX
ENV

command -v aws >/dev/null || snap install aws-cli --classic
command -v docker >/dev/null || { apt-get update && apt-get install -y docker.io; }
if ! docker info 2>/dev/null | grep -qi nvidia; then
  # La AMI Deep Learning Base ya trae el NVIDIA Container Toolkit; esto es solo por si acaso.
  nvidia-ctk runtime configure --runtime=docker && systemctl restart docker || true
fi

# ---------------------------------------------------------------- vLLM
cat > /opt/refillmx/start-vllm.sh <<'SH'
#!/bin/bash
# Lee la configuración de SSM y arranca vLLM. Se vuelve a leer en cada restart,
# así que cambiar de modelo = actualizar el parámetro + `systemctl restart refillmx-vllm`.
set -euo pipefail
source /etc/refillmx/aws.env
get() { aws ssm get-parameter --region "$AWS_REGION" --with-decryption --name "$PARAM_PREFIX/$1" --query Parameter.Value --output text 2>/dev/null || true; }

get config > /etc/refillmx/vllm.conf
chmod 600 /etc/refillmx/vllm.conf
# shellcheck disable=SC1091
source /etc/refillmx/vllm.conf

umask 077
{
  echo "VLLM_API_KEY=$(get api-key)"
  hf="$(get hf-token)"; [ -n "$hf" ] && echo "HF_TOKEN=$hf"
  echo "TRITON_CACHE_DIR=/root/.cache/vllm/triton"
  echo "TORCHINDUCTOR_CACHE_DIR=/root/.cache/vllm/inductor"
} > /run/refillmx-vllm.env
grep -q '^VLLM_API_KEY=.\+' /run/refillmx-vllm.env || { echo "Falta $PARAM_PREFIX/api-key en SSM" >&2; exit 1; }

args=(
  "$MODEL"
  --served-model-name "${SERVED_MODEL_NAME:-$MODEL}"
  --host 0.0.0.0 --port 8000
  --max-model-len "${MAX_MODEL_LEN:-16384}"
  --max-num-seqs "${MAX_NUM_SEQS:-64}"
  --gpu-memory-utilization "${GPU_MEMORY_UTILIZATION:-0.92}"
)
[ -n "${TOOL_CALL_PARSER:-}" ] && args+=(--enable-auto-tool-choice --tool-call-parser "$TOOL_CALL_PARSER")
[ -n "${LIMIT_MM_PER_PROMPT:-}" ] && args+=(--limit-mm-per-prompt "$LIMIT_MM_PER_PROMPT")
[ -n "${REASONING_PARSER:-}" ] && args+=(--reasoning-parser "$REASONING_PARSER")
[ -n "${DEFAULT_CHAT_TEMPLATE_KWARGS:-}" ] && args+=(--default-chat-template-kwargs "$DEFAULT_CHAT_TEMPLATE_KWARGS")
# shellcheck disable=SC2206
[ -n "${EXTRA_ARGS:-}" ] && args+=($EXTRA_ARGS)

# Arranque rápido: pesos en S3 (misma región) leídos directo a la GPU con Run:ai Model Streamer
# (viene en la imagen vllm-openai). 35 GB en ~20 s contra ~4 min bajándolos de Hugging Face.
# Lo prepara `gpu.sh s3-subir`. El contenedor no alcanza el IMDSv2 de la instancia (hop limit 1),
# así que se le pasan credenciales temporales del rol, que solo se usan al cargar los pesos.
if [ -n "${MODEL_S3_URI:-}" ]; then
  args[0]="$MODEL_S3_URI"
  args+=(--load-format runai_streamer --model-loader-extra-config "{\"concurrency\":${RUNAI_CONCURRENCY:-32}}")
  {
    echo "AWS_REGION=$AWS_REGION"
    echo "AWS_DEFAULT_REGION=$AWS_REGION"
    aws configure export-credentials --format env-no-export
  } >> /run/refillmx-vllm.env
fi

# Pesos: por defecto en el NVMe local de la g6e (rápido; se borra al apagar y se vuelven a
# bajar de Hugging Face en ~4 min). MODEL_CACHE=ebs los guarda en el disco EBS persistente,
# que con gp3 base lee a ~125 MB/s (~5 min por 35 GB) y mucho más lento tras agrandarlo.
HF_DIR=/opt/refillmx/hf
if [ "${MODEL_CACHE:-nvme}" = nvme ] && mountpoint -q /opt/dlami/nvme; then
  HF_DIR=/opt/dlami/nvme/hf; mkdir -p "$HF_DIR"
fi

docker rm -f vllm >/dev/null 2>&1 || true
exec docker run --rm --name vllm --gpus all --ipc=host \
  -p 127.0.0.1:8000:8000 \
  --env-file /run/refillmx-vllm.env \
  -v "$HF_DIR":/root/.cache/huggingface \
  -v /opt/refillmx/vllm-cache:/root/.cache/vllm \
  -v /opt/refillmx/flashinfer-cache:/root/.cache/flashinfer \
  "${VLLM_IMAGE:-vllm/vllm-openai:v0.34.0}" "${args[@]}"
SH
chmod 700 /opt/refillmx/start-vllm.sh

cat > /etc/systemd/system/refillmx-vllm.service <<'UNIT'
[Unit]
Description=Clabe402 vLLM (OpenAI-compatible)
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
ExecStart=/opt/refillmx/start-vllm.sh
ExecStop=/usr/bin/docker stop -t 30 vllm
Restart=on-failure
RestartSec=15
TimeoutStartSec=0

[Install]
WantedBy=multi-user.target
UNIT

# ---------------------------------------------------------------- Caddy (HTTPS)
cat > /opt/refillmx/start-caddy.sh <<'SH'
#!/bin/bash
# El dominio (p. ej. 3-14-15-92.sslip.io, de la Elastic IP) lo fija gpu.sh en SSM antes de
# lanzar la instancia, así el certificado sale para la IP fija y no para la temporal.
set -euo pipefail
source /etc/refillmx/aws.env
HOST=$(aws ssm get-parameter --region "$AWS_REGION" --name "$PARAM_PREFIX/host" --query Parameter.Value --output text)
cat > /etc/refillmx/Caddyfile <<CADDY
$HOST {
	# Solo la API y el healthcheck salen a internet; /metrics se queda adentro.
	@public path /v1/* /health
	handle @public {
		reverse_proxy 127.0.0.1:8000 {
			flush_interval -1
			transport http {
				read_timeout 10m
			}
		}
	}
	handle {
		respond 404
	}
	log {
		output discard
	}
}
CADDY
docker rm -f caddy >/dev/null 2>&1 || true
exec docker run --rm --name caddy --network host \
  -v /etc/refillmx/Caddyfile:/etc/caddy/Caddyfile:ro \
  -v /opt/refillmx/caddy-data:/data -v /opt/refillmx/caddy-config:/config \
  caddy:2.10
SH
chmod 700 /opt/refillmx/start-caddy.sh

cat > /etc/systemd/system/refillmx-caddy.service <<'UNIT'
[Unit]
Description=Clabe402 Caddy (HTTPS sslip.io)
After=docker.service network-online.target
Requires=docker.service
Wants=network-online.target

[Service]
ExecStart=/opt/refillmx/start-caddy.sh
ExecStop=/usr/bin/docker stop caddy
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
UNIT

# ---------------------------------------------------------------- Auto-apagado por inactividad
cat > /opt/refillmx/idle-check.sh <<'SH'
#!/bin/bash
# Cada minuto: si vLLM generó menos de MIN_TOKENS tokens en los últimos IDLE_MINUTES y no hay
# peticiones corriendo, apaga (la instancia se crea con shutdown-behavior=stop: se DETIENE, no se borra).
# Se cuentan tokens generados y no peticiones, para que un "ping" chiquito cada pocos minutos no
# mantenga prendida una GPU de ~USD 1.86/h.
set -uo pipefail
source /etc/refillmx/vllm.conf 2>/dev/null || true
IDLE_MINUTES="${IDLE_MINUTES:-10}"
MIN_TOKENS="${MIN_TOKENS:-500}"
GRACE_SECONDS="${GRACE_SECONDS:-600}"
[ "$IDLE_MINUTES" = "0" ] && exit 0
up=$(cut -d. -f1 /proc/uptime)
[ "$up" -lt "$GRACE_SECONDS" ] && exit 0   # deja tiempo para descargar pesos y arrancar vLLM
metrics=$(curl -sf --max-time 5 http://127.0.0.1:8000/metrics) || metrics=""
read -r tokens running < <(printf '%s\n' "$metrics" |
  awk '/^vllm:generation_tokens_total/ {t+=$NF} /^vllm:num_requests_running/ {r+=$NF} END {printf "%d %d\n", t, r}')
state=/run/refillmx-idle   # en /run: se borra solo al apagar, cada arranque empieza su ventana de cero
now=$(date +%s)
if [ ! -f "$state" ] || [ "${running:-0}" -gt 0 ]; then
  echo "${tokens:-0} $now" > "$state"; exit 0
fi
read -r start_tokens since < "$state"
# vLLM reiniciado: el contador volvió a empezar
if [ "${tokens:-0}" -lt "$start_tokens" ]; then echo "${tokens:-0} $now" > "$state"; exit 0; fi
[ $((now - since)) -lt $((IDLE_MINUTES * 60)) ] && exit 0
if [ $((tokens - start_tokens)) -lt "$MIN_TOKENS" ]; then
  logger -t refillmx-idle "Menos de $MIN_TOKENS tokens en $IDLE_MINUTES min: apagando para cuidar créditos"
  rm -f "$state"
  shutdown -h now
else
  echo "$tokens $now" > "$state"   # hubo uso real: empieza otra ventana
fi
SH
chmod 700 /opt/refillmx/idle-check.sh

cat > /etc/systemd/system/refillmx-idle.service <<'UNIT'
[Unit]
Description=Clabe402 auto-apagado por inactividad
[Service]
Type=oneshot
ExecStart=/opt/refillmx/idle-check.sh
UNIT
cat > /etc/systemd/system/refillmx-idle.timer <<'UNIT'
[Unit]
Description=Revisa inactividad de vLLM cada minuto
[Timer]
OnBootSec=2min
OnUnitActiveSec=1min
[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now refillmx-caddy.service refillmx-vllm.service refillmx-idle.timer
echo "Clabe402 bootstrap listo"
