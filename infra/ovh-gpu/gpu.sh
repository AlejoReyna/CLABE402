#!/usr/bin/env bash
# Clabe402 · GPU propia en OVHcloud Public Cloud (instancia l40s-90, NVIDIA L40S 48 GB) sirviendo vLLM.
# Mismo modelo y flags que infra/aws-gpu; segundo proveedor por si AWS no tiene capacidad.
#
#   ./infra/ovh-gpu/gpu.sh regiones           # en qué regiones de tu proyecto hay l40s-90 (gratis)
#   ./infra/ovh-gpu/gpu.sh crear              # una sola vez: llave SSH, firewall, instancia (EMPIEZA A COBRAR)
#   ./infra/ovh-gpu/gpu.sh config-subir       # copia config + llave de vLLM + credencial de shelve y reinicia vLLM
#   ./infra/ovh-gpu/gpu.sh prender            # saca del shelve y espera a que el modelo responda
#   ./infra/ovh-gpu/gpu.sh apagar             # shelve: deja de cobrar la GPU (solo cobra el snapshot)
#   ./infra/ovh-gpu/gpu.sh estado             # estado, IP, URL y salud
#   ./infra/ovh-gpu/gpu.sh modelo <hf-id> [VAR=valor ...]   # cambia de modelo y reinicia vLLM
#   ./infra/ovh-gpu/gpu.sh logs [n]           # últimas n líneas del log de vLLM
#   ./infra/ovh-gpu/gpu.sh ssh                # entra a la instancia
#   ./infra/ovh-gpu/gpu.sh gateway            # imprime las variables para .env.production
#   ./infra/ovh-gpu/gpu.sh destruir           # borra instancia, credencial y firewall (pide confirmación)
#
# OJO: en OVH una instancia DETENIDA (SHUTOFF) se cobra igual que prendida. "apagar" usa shelve.
#
# Requisitos: `openstack` (python-openstackclient), jq, curl, ssh, openssl y las variables OS_* del
# openrc del usuario de OpenStack de tu proyecto (Public Cloud → Users & Roles → Download OpenStack RC).
# Variables: OS_REGION_NAME (región del openrc, p. ej. GRA11/BHS5), GPU_FLAVOR (l40s-90),
#            GPU_IMAGE ("Ubuntu 24.04"), GPU_NAME (refillmx-gpu), SSH_KEY (~/.ssh/refillmx-ovh).
set -euo pipefail

NAME="${GPU_NAME:-refillmx-gpu}"
FLAVOR="${GPU_FLAVOR:-l40s-90}"
IMAGE="${GPU_IMAGE:-Ubuntu 24.04}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/refillmx-ovh}"
STATE_DIR="${REFILLMX_OVH_DIR:-$HOME/.config/refillmx/ovh-gpu}"   # secretos locales, NUNCA en git
DIR="$(cd "$(dirname "$0")" && pwd)"
for bin in openstack jq curl ssh scp openssl; do command -v "$bin" >/dev/null || { echo "Falta '$bin' en tu PATH" >&2; exit 1; }; done
[ -n "${OS_AUTH_URL:-}" ] || { echo "Carga primero el openrc de OVH: source openrc.sh" >&2; exit 1; }
mkdir -p "$STATE_DIR"; chmod 700 "$STATE_DIR"

DEFAULT_CONFIG=$(cat <<'CONF'
MODEL=Qwen/Qwen3.6-35B-A3B-FP8
SERVED_MODEL_NAME=Qwen/Qwen3.6-35B-A3B-FP8
MAX_MODEL_LEN=16384
MAX_NUM_SEQS=64
GPU_MEMORY_UTILIZATION=0.92
TOOL_CALL_PARSER=qwen3_coder
REASONING_PARSER=qwen3
DEFAULT_CHAT_TEMPLATE_KWARGS='{"enable_thinking":false}'
EXTRA_ARGS='--language-model-only --cudagraph-capture-sizes 1 2 4 8 16 32 64'
VLLM_IMAGE=vllm/vllm-openai:v0.34.0
IDLE_MINUTES=30
CONF
)

say() { printf '\033[1m%s\033[0m\n' "$*" >&2; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
os() { openstack "$@"; }

server_json() { os server show "$NAME" -f json 2>/dev/null || true; }
need_server() { local j; j=$(server_json); [ -n "$j" ] || die "No existe '$NAME'. Corre primero: $0 crear"; echo "$j"; }
server_status() { need_server | jq -r .status; }
server_ip() {  # IPv4 pública de Ext-Net
  need_server | jq -r '.addresses | (if type=="string" then . else tostring end)' \
    | grep -oE '([0-9]{1,3}\.){3}[0-9]{1,3}' | head -1
}
host() { echo "$(server_ip | tr . -).sslip.io"; }
health() { curl -s -o /dev/null -w '%{http_code}' --max-time 5 "https://$(host)/health" || true; }
remote() { ssh -i "$SSH_KEY" -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10 "ubuntu@$(server_ip)" "$@"; }
config_file() { [ -s "$STATE_DIR/vllm.conf" ] || { echo "$DEFAULT_CONFIG" > "$STATE_DIR/vllm.conf"; }; echo "$STATE_DIR/vllm.conf"; }
config_value() { sed -n "s/^$1=//p" "$(config_file)"; }
api_key() {
  [ -s "$STATE_DIR/api-key" ] || { umask 077; echo "vllm-$(openssl rand -hex 24)" > "$STATE_DIR/api-key"; }
  cat "$STATE_DIR/api-key"
}

cmd_regiones() {
  say "Regiones del proyecto con $FLAVOR (precio: ver catálogo; ~USD 1.80/h en la cuenta WS):"
  for r in $(os region list -f value -c Region); do
    if os --os-region-name "$r" flavor show "$FLAVOR" >/dev/null 2>&1; then echo "  $r"; fi
  done
}

cmd_crear() {
  [ -z "$(server_json)" ] || die "Ya existe '$NAME'. Usa prender/apagar."
  say "Región $OS_REGION_NAME · $FLAVOR · imagen '$IMAGE'"
  os flavor show "$FLAVOR" >/dev/null 2>&1 || die "$FLAVOR no existe en $OS_REGION_NAME. Prueba: $0 regiones"

  say "1/3 Llave SSH ($SSH_KEY)"
  [ -f "$SSH_KEY" ] || ssh-keygen -t ed25519 -N '' -C "$NAME" -f "$SSH_KEY" >/dev/null
  os keypair show "$NAME" >/dev/null 2>&1 || os keypair create --public-key "$SSH_KEY.pub" "$NAME" >/dev/null

  say "2/3 Firewall: 80/443 abiertos, 22 solo desde tu IP"
  local myip; myip=$(curl -sf --max-time 5 https://api.ipify.org) || die "No pude ver tu IP pública"
  if ! os security group show "$NAME" >/dev/null 2>&1; then
    os security group create "$NAME" --description "Clabe402 vLLM HTTPS" >/dev/null
    for port in 80 443; do os security group rule create --ingress --protocol tcp --dst-port "$port" --remote-ip 0.0.0.0/0 "$NAME" >/dev/null; done
  fi
  os security group rule create --ingress --protocol tcp --dst-port 22 --remote-ip "$myip/32" "$NAME" >/dev/null 2>&1 || true

  say "3/3 Instancia (desde aquí cobra ~USD 1.80/h hasta que hagas '$0 apagar')"
  os server create "$NAME" --flavor "$FLAVOR" --image "$IMAGE" --network Ext-Net \
    --key-name "$NAME" --security-group "$NAME" --user-data "$DIR/user-data.sh" --wait >/dev/null
  say "Creada. IP $(server_ip). El bootstrap (driver + Docker + imagen vLLM) tarda ~10-15 min y reinicia."
  say "Luego corre: $0 config-subir"
}

shelve_credential() {  # credencial de aplicación que solo puede hacer shelve de esta instancia
  local id rules; id=$(need_server | jq -r .id)
  rules=$(jq -cn --arg id "$id" '[
    {service:"compute", method:"GET",  path:"/v2.1"},
    {service:"compute", method:"GET",  path:("/v2.1/servers/" + $id)},
    {service:"compute", method:"POST", path:("/v2.1/servers/" + $id + "/action")}]')
  os application credential delete "$NAME-shelve" >/dev/null 2>&1 || true
  os application credential create "$NAME-shelve" --description "Clabe402: auto-shelve por inactividad" \
    --access-rules "$rules" -f json 2>/dev/null \
  || os application credential create "$NAME-shelve" --description "Clabe402: auto-shelve por inactividad" -f json
}

cmd_config_subir() {
  local status; status=$(server_status); [ "$status" = ACTIVE ] || die "La instancia está $status. Prende primero."
  remote 'test -f /var/lib/refillmx/bootstrap-ok' || die "El bootstrap no ha terminado (ver: $0 ssh → /var/log/refillmx-bootstrap.log)"
  say "Subiendo config y llave de vLLM"
  local tmp; tmp=$(mktemp -d); trap 'rm -rf "$tmp"' RETURN
  umask 077
  cp "$(config_file)" "$tmp/vllm.conf"
  { echo "VLLM_API_KEY=$(api_key)"; [ -n "${HF_TOKEN:-}" ] && echo "HF_TOKEN=$HF_TOKEN"; } > "$tmp/secrets.env"
  if [ ! -s "$STATE_DIR/openstack.env" ]; then
    say "Creando credencial de aplicación para el auto-shelve"
    local cred; cred=$(shelve_credential)
    {
      echo "OS_AUTH_TYPE=v3applicationcredential"
      echo "OS_AUTH_URL=$OS_AUTH_URL"
      echo "OS_REGION_NAME=$OS_REGION_NAME"
      echo "OS_INTERFACE=public"
      echo "OS_IDENTITY_API_VERSION=3"
      echo "OS_APPLICATION_CREDENTIAL_ID=$(jq -r .id <<<"$cred")"
      echo "OS_APPLICATION_CREDENTIAL_SECRET=$(jq -r .secret <<<"$cred")"
    } > "$STATE_DIR/openstack.env"
  fi
  cp "$STATE_DIR/openstack.env" "$tmp/openstack.env"
  scp -q -i "$SSH_KEY" "$tmp"/{vllm.conf,secrets.env,openstack.env} "ubuntu@$(server_ip):/tmp/"
  remote 'sudo install -m 600 -o root /tmp/vllm.conf /tmp/secrets.env /tmp/openstack.env /etc/refillmx/ && rm -f /tmp/vllm.conf /tmp/secrets.env /tmp/openstack.env && sudo systemctl restart refillmx-vllm refillmx-caddy'
  say "Listo. vLLM baja los pesos (~35 GB) la primera vez: $0 estado"
}

wait_health() {
  say "Esperando a que https://$(host)/health responda 200…"
  for _ in $(seq 1 120); do [ "$(health)" = 200 ] && { say "Listo: https://$(host)/v1"; return; }; sleep 10; done
  die "No respondió en 20 min. Revisa: $0 logs"
}

cmd_prender() {
  local status; status=$(server_status)
  case "$status" in
    ACTIVE) ;;
    SHELVED|SHELVED_OFFLOADED) say "Sacando del shelve (cobra ~USD 1.80/h desde ahora)"; os server unshelve "$NAME" --wait ;;
    SHUTOFF) say "Arrancando (estaba detenida, y cobrando)"; os server start "$NAME" ;;
    *) die "Estado inesperado: $status" ;;
  esac
  wait_health
}

cmd_apagar() {
  local status; status=$(server_status)
  case "$status" in
    SHELVED|SHELVED_OFFLOADED) say "Ya está guardada (shelve)."; return ;;
  esac
  say "Shelve de '$NAME' (snapshot del disco; deja de cobrar la GPU)"
  os server shelve "$NAME"
  for _ in $(seq 1 90); do
    case "$(server_status)" in SHELVED_OFFLOADED) say "Guardada."; return ;; esac; sleep 10
  done
  say "Sigue guardándose; revisa con: $0 estado"
}

cmd_estado() {
  local j; j=$(need_server)
  echo "Instancia: $(jq -r .id <<<"$j")  ($FLAVOR, $OS_REGION_NAME)"
  echo "Estado:    $(jq -r .status <<<"$j")"
  if [ "$(jq -r .status <<<"$j")" = ACTIVE ]; then
    echo "URL:       https://$(host)/v1"
    echo "Salud:     $(health)"
  fi
  echo "Modelo:    $(config_value SERVED_MODEL_NAME)"
}

cmd_modelo() {
  [ $# -ge 1 ] || die "Uso: $0 modelo <hf-id> [VAR=valor ...]"
  local f; f=$(config_file)
  sed -i.bak -e "s#^MODEL=.*#MODEL=$1#" -e "s#^SERVED_MODEL_NAME=.*#SERVED_MODEL_NAME=$1#" "$f"; shift
  for kv in "$@"; do
    k=${kv%%=*}
    if grep -q "^$k=" "$f"; then sed -i.bak "s#^$k=.*#$kv#" "$f"; else echo "$kv" >> "$f"; fi
  done
  rm -f "$f.bak"
  cmd_config_subir
}

cmd_logs() { remote "sudo journalctl -u refillmx-vllm -n ${1:-80} --no-pager"; }
cmd_ssh() { remote "$@"; }

cmd_gateway() {
  echo "UPSTREAM_LLM_BASE_URL=https://$(host)/v1"
  echo "UPSTREAM_LLM_API_KEY=$(api_key)"
  echo "UPSTREAM_MODEL_ID=$(config_value SERVED_MODEL_NAME)"
  echo "UPSTREAM_TIMEOUT_MS=180000"
}

cmd_destruir() {
  read -r -p "Esto BORRA '$NAME' (instancia, credencial de shelve, firewall y llave en OVH). Escribe el nombre para confirmar: " ok
  [ "$ok" = "$NAME" ] || die "Cancelado"
  os server delete "$NAME" --wait || true
  os application credential delete "$NAME-shelve" 2>/dev/null || true
  rm -f "$STATE_DIR/openstack.env"
  os security group delete "$NAME" 2>/dev/null || true
  os keypair delete "$NAME" 2>/dev/null || true
  say "Borrado. Revisa en el panel que no queden snapshots de shelve (cobran almacenamiento)."
}

cmd="${1:-}"; shift || true
case "$cmd" in
  regiones) cmd_regiones ;;
  crear) cmd_crear ;;
  config-subir) cmd_config_subir ;;
  prender) cmd_prender ;;
  apagar) cmd_apagar ;;
  estado) cmd_estado ;;
  modelo) cmd_modelo "$@" ;;
  logs) cmd_logs "$@" ;;
  ssh) cmd_ssh "$@" ;;
  gateway) cmd_gateway ;;
  destruir) cmd_destruir ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 1 ;;
esac
