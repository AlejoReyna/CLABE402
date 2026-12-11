#!/bin/bash
# Clabe402 · arranque de la instancia GPU en OVHcloud Public Cloud (l40s-90 + Ubuntu 24.04).
# Cloud-init lo ejecuta una sola vez, al crear la instancia. Deja instalados:
#   - driver NVIDIA + NVIDIA Container Toolkit + Docker (la imagen de OVH es Ubuntu pelón)
#   - refillmx-vllm.service : vLLM en Docker; espera a que gpu.sh suba la configuración por SSH
#   - refillmx-caddy.service: HTTPS automático (Let's Encrypt) en https://<ip-con-guiones>.sslip.io
#   - refillmx-idle.timer   : guarda (shelve) la instancia si nadie la usa
# Diferencias con infra/aws-gpu:
#   - No hay SSM: la llave y la config NO van en el user-data (cualquiera en la VM lo puede leer
#     del metadata). gpu.sh las copia por SSH a /etc/refillmx/ con permisos 600.
#   - En OVH una instancia DETENIDA se cobra completa. Por eso el auto-apagado no hace
#     `shutdown`: hace `shelve` con una credencial de aplicación que solo sirve para eso.
#   - El disco raíz de la l40s-90 ya es NVMe local de 400 GB: los pesos viven ahí y sobreviven
#     al shelve (van en el snapshot).
set -euxo pipefail
exec > >(tee -a /var/log/refillmx-bootstrap.log) 2>&1
export DEBIAN_FRONTEND=noninteractive

mkdir -p /opt/refillmx/{hf,vllm-cache,flashinfer-cache,caddy-data,caddy-config} /var/lib/refillmx /etc/refillmx
chmod 700 /etc/refillmx

# ---------------------------------------------------------------- Driver, Docker y toolkit
apt-get update
apt-get install -y ca-certificates curl gnupg jq docker.io python3-openstackclient ubuntu-drivers-common
if ! command -v nvidia-smi >/dev/null; then
  ubuntu-drivers install --gpgpu "nvidia:${NVIDIA_DRIVER:-570}-server"
  apt-get install -y "nvidia-utils-${NVIDIA_DRIVER:-570}-server"
fi
if ! command -v nvidia-ctk >/dev/null; then
  curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
  curl -fsSL https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list \
    | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' \
    > /etc/apt/sources.list.d/nvidia-container-toolkit.list
  apt-get update && apt-get install -y nvidia-container-toolkit
fi
nvidia-ctk runtime configure --runtime=docker
systemctl enable docker

# ---------------------------------------------------------------- vLLM
cat > /opt/refillmx/start-vllm.sh <<'SH'
#!/bin/bash
# Config en /etc/refillmx/vllm.conf (la sube `gpu.sh config-subir`) y secretos en
# /etc/refillmx/secrets.env (VLLM_API_KEY, HF_TOKEN opcional). Se releen en cada restart.
set -euo pipefail
for f in /etc/refillmx/vllm.conf /etc/refillmx/secrets.env; do
  [ -s "$f" ] || { echo "Falta $f: corre 'gpu.sh config-subir' desde tu máquina" >&2; exit 1; }
done
# shellcheck disable=SC1091
source /etc/refillmx/vllm.conf
grep -q '^VLLM_API_KEY=.\+' /etc/refillmx/secrets.env || { echo "Falta VLLM_API_KEY" >&2; exit 1; }

umask 077
{
  cat /etc/refillmx/secrets.env
  echo "TRITON_CACHE_DIR=/root/.cache/vllm/triton"
  echo "TORCHINDUCTOR_CACHE_DIR=/root/.cache/vllm/inductor"
} > /run/refillmx-vllm.env

args=(
  "$MODEL"
  --served-model-name "${SERVED_MODEL_NAME:-$MODEL}"
  --host 0.0.0.0 --port 8000
  --max-model-len "${MAX_MODEL_LEN:-16384}"
  --max-num-seqs "${MAX_NUM_SEQS:-64}"
  --gpu-memory-utilization "${GPU_MEMORY_UTILIZATION:-0.92}"
)
[ -n "${TOOL_CALL_PARSER:-}" ] && args+=(--enable-auto-tool-choice --tool-call-parser "$TOOL_CALL_PARSER")
[ -n "${REASONING_PARSER:-}" ] && args+=(--reasoning-parser "$REASONING_PARSER")
[ -n "${DEFAULT_CHAT_TEMPLATE_KWARGS:-}" ] && args+=(--default-chat-template-kwargs "$DEFAULT_CHAT_TEMPLATE_KWARGS")
# shellcheck disable=SC2206
[ -n "${EXTRA_ARGS:-}" ] && args+=($EXTRA_ARGS)

docker rm -f vllm >/dev/null 2>&1 || true
exec docker run --rm --name vllm --gpus all --ipc=host \
  -p 127.0.0.1:8000:8000 \
  --env-file /run/refillmx-vllm.env \
  -v /opt/refillmx/hf:/root/.cache/huggingface \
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
ConditionPathExists=/etc/refillmx/secrets.env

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
# El dominio sale de la IP pública actual (el metadata de OpenStack la da), así que si OVH
# cambia la IP al sacar la instancia del shelve, Caddy pide certificado para la nueva sola.
set -euo pipefail
ip=$(curl -sf --max-time 5 http://169.254.169.254/latest/meta-data/public-ipv4 || true)
[ -n "$ip" ] || ip=$(ip -4 route get 1.1.1.1 | awk '{for(i=1;i<=NF;i++) if($i=="src") print $(i+1)}')
HOST="${ip//./-}.sslip.io"
echo "$HOST" > /etc/refillmx/host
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

# ---------------------------------------------------------------- Auto-guardado por inactividad
cat > /opt/refillmx/idle-check.sh <<'SH'
#!/bin/bash
# Cada 5 min: si el contador de peticiones de vLLM no se movió en IDLE_MINUTES, hace SHELVE
# de esta misma instancia (deja de cobrar GPU; solo cobra el snapshot). Usa la credencial de
# aplicación de /etc/refillmx/openstack.env, que sube `gpu.sh config-subir`. Sin ella solo avisa
# en el log: un `shutdown` aquí NO ahorra nada en OVH.
set -uo pipefail
source /etc/refillmx/vllm.conf 2>/dev/null || true
IDLE_MINUTES="${IDLE_MINUTES:-30}"
[ "$IDLE_MINUTES" = "0" ] && exit 0
up=$(cut -d. -f1 /proc/uptime)
[ "$up" -lt $((IDLE_MINUTES * 60 + 900)) ] && exit 0   # deja tiempo para descargar pesos y arrancar
metrics=$(curl -sf --max-time 5 http://127.0.0.1:8000/metrics) || metrics=""
count=$(printf '%s\n' "$metrics" | awk '/^vllm:request_success_total/ {s+=$NF} /^vllm:num_requests_running/ {r+=$NF} END {printf "%d-%d", s, r}')
state=/var/lib/refillmx/idle
now=$(date +%s)
if [ ! -f "$state" ] || [ "$(cut -d' ' -f1 "$state")" != "$count" ]; then
  echo "$count $now" > "$state"; exit 0
fi
since=$(cut -d' ' -f2 "$state")
[ $((now - since)) -ge $((IDLE_MINUTES * 60)) ] || exit 0
if [ ! -s /etc/refillmx/openstack.env ]; then
  logger -t refillmx-idle "Sin peticiones en $IDLE_MINUTES min, pero no hay credencial para shelve: SIGUE COBRANDO"
  exit 0
fi
logger -t refillmx-idle "Sin peticiones en $IDLE_MINUTES min: shelve para cuidar créditos"
rm -f "$state"
set -a; source /etc/refillmx/openstack.env; set +a
server_id=$(curl -sf --max-time 5 http://169.254.169.254/openstack/latest/meta_data.json | jq -r .uuid)
openstack server shelve "$server_id"
SH
chmod 700 /opt/refillmx/idle-check.sh

cat > /etc/systemd/system/refillmx-idle.service <<'UNIT'
[Unit]
Description=Clabe402 auto-shelve por inactividad
[Service]
Type=oneshot
ExecStart=/opt/refillmx/idle-check.sh
UNIT
cat > /etc/systemd/system/refillmx-idle.timer <<'UNIT'
[Unit]
Description=Revisa inactividad de vLLM cada 5 minutos
[Timer]
OnBootSec=5min
OnUnitActiveSec=5min
[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable refillmx-caddy.service refillmx-vllm.service refillmx-idle.timer
# Bajar la imagen de vLLM (~25 GB) ahora para que el primer arranque no la espere.
docker pull vllm/vllm-openai:v0.34.0 || true
touch /var/lib/refillmx/bootstrap-ok
echo "Clabe402 bootstrap listo; reiniciando para cargar el driver NVIDIA"
reboot
