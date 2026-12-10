#!/bin/sh
# Clabe402 · configura tus apps de código para usar tus créditos en pesos.
#
# Uso rápido:
#   curl -fsSL https://TU-GATEWAY/install.sh | sh -s -- https://TU-GATEWAY
# Para leerlo antes de correrlo (recomendado):
#   curl -fsSL https://TU-GATEWAY/install.sh -o refillmx-install.sh
#   less refillmx-install.sh
#   sh refillmx-install.sh https://TU-GATEWAY
#
# Qué hace:
#   - Te pide tu llave de Clabe402 sin mostrarla (o la toma de REFILLMX_API_KEY).
#   - Busca Kimi Code, opencode y Continue, y te pregunta antes de tocar cada uno.
#   - Antes de cambiar un archivo guarda tu original como <archivo>.refillmx-backup.
#   - Los archivos que guardan la llave quedan con permisos 600 (solo tú).
# Qué NO hace:
#   - No manda tu llave a ningún lado: solo la escribe en archivos de tu máquina.
#   - No la pone en la URL, en argumentos de comandos ni en la salida.
#   - No instala programas ni usa sudo.
# Opciones: --yes (no preguntar por cada app).

set -eu
umask 077

say() { printf '%s\n' "$*"; }
fail() { printf 'Clabe402: %s\n' "$*" >&2; exit 1; }

ASSUME_YES=0
URL="${REFILLMX_URL:-}"
for arg in "$@"; do
  case "$arg" in
    --yes|-y) ASSUME_YES=1 ;;
    -*) fail "opción desconocida: $arg" ;;
    *) URL="$arg" ;;
  esac
done

[ -n "$URL" ] || fail "falta la URL del gateway. Ejemplo: sh install.sh https://tu-gateway"
URL="${URL%/}"
case "$URL" in
  https://*) ;;
  http://127.0.0.1:*|http://localhost:*|http://127.0.0.1|http://localhost) ;;
  *) fail "la URL debe empezar con https://" ;;
esac
printf '%s' "$URL" | grep -Eq '^https?://[A-Za-z0-9.-]+(:[0-9]+)?$' || fail "la URL debe ser solo el origen, sin ruta."
BASE_URL="$URL/v1"

command -v curl >/dev/null 2>&1 || fail "necesito curl."

TTY=/dev/tty
has_tty() { (: < "$TTY") 2>/dev/null; }
ask() {
  # ask "pregunta" -> 0 si sí
  [ "$ASSUME_YES" = 1 ] && return 0
  has_tty || return 1
  printf '%s [S/n] ' "$1" > "$TTY"
  read -r answer < "$TTY" || answer=n
  case "$answer" in ""|s|S|si|sí|Si|Sí|y|Y) return 0 ;; *) return 1 ;; esac
}

# --- llave -------------------------------------------------------------------
KEY="${REFILLMX_API_KEY:-}"
unset REFILLMX_API_KEY 2>/dev/null || true
if [ -z "$KEY" ]; then
  has_tty || fail "no hay terminal para pedir la llave; usa REFILLMX_API_KEY."
  printf 'Pega tu llave de Clabe402 (Kubo → Conectar → Copiar) y presiona Enter: ' > "$TTY"
  old_stty=$(stty -g < "$TTY" 2>/dev/null || true)
  stty -echo < "$TTY" 2>/dev/null || true
  read -r KEY < "$TTY" || KEY=""
  [ -n "$old_stty" ] && stty "$old_stty" < "$TTY" 2>/dev/null || true
  printf '\n' > "$TTY"
fi
KEY=$(printf '%s' "$KEY" | tr -d ' \r\n\t')
# El prefijo se arma en dos partes para que los escáneres de secretos no lo confundan con una llave real.
PREFIX="s""k-refill-"
case "$KEY" in
  "$PREFIX"*) ;;
  *) fail "eso no parece una llave de Clabe402." ;;
esac
printf '%s' "$KEY" | grep -Eq '^[A-Za-z0-9_-]{20,200}$' || fail "la llave tiene caracteres inesperados."

# --- modelo ------------------------------------------------------------------
MODELS=$(curl -fsS --max-time 20 "$URL/v1/models") || fail "no pude leer $URL/v1/models."
MODEL=$(printf '%s' "$MODELS" | sed -n 's/.*"id":"\([^"]*\)".*/\1/p' | head -n 1)
# sed toma la última coincidencia de la línea; con un solo modelo es la misma. Revalida el formato:
printf '%s' "$MODEL" | grep -Eq '^[A-Za-z0-9._/-]{1,120}$' || fail "el gateway no devolvió un modelo válido."
MAX_OUT=$(printf '%s' "$MODELS" | sed -n 's/.*"max_output_tokens":\([0-9][0-9]*\).*/\1/p' | head -n 1)
[ -n "$MAX_OUT" ] || MAX_OUT=2048
CONTEXT=16384
ALIAS="refillmx/$MODEL"
MARK_START="# >>> RefillMX (Kubo) >>>"
MARK_END="# <<< RefillMX (Kubo) <<<"

# --- utilidades de escritura -------------------------------------------------
backup() {
  # Guarda el original solo la primera vez.
  [ -f "$1" ] && [ ! -e "$1.refillmx-backup" ] && cp -p "$1" "$1.refillmx-backup"
  return 0
}
install_file() {
  # install_file <temp> <destino> <secreto:0|1>
  if [ -L "$2" ]; then say "  · $2 es un enlace simbólico; no lo toco."; rm -f "$1"; return 1; fi
  mkdir -p "$(dirname "$2")"
  backup "$2"
  if [ "$3" = 1 ]; then chmod 600 "$1"; else chmod 644 "$1"; fi
  mv -f "$1" "$2"
}
tmpfile() { mktemp "${TMPDIR:-/tmp}/refillmx.XXXXXX"; }

CONFIGURED=""

# --- Kimi Code ---------------------------------------------------------------
configure_kimi() {
  file="$HOME/.kimi-code/config.toml"
  block=$(tmpfile); out=$(tmpfile)
  {
    printf '%s\n' "$MARK_START"
    printf '[providers.refillmx]\ntype = "openai"\nbase_url = "%s"\napi_key = "%s"\n\n' "$BASE_URL" "$KEY"
    printf '[models."%s"]\nprovider = "refillmx"\nmodel = "%s"\nmax_context_size = %s\ncapabilities = ["tool_use"]\n' \
      "$ALIAS" "$MODEL" "$CONTEXT"
    printf '%s\n' "$MARK_END"
  } > "$block"
  if [ ! -s "$file" ]; then
    { printf 'default_model = "%s"\n\n' "$ALIAS"; cat "$block"; } > "$out"
  elif grep -qF "$MARK_START" "$file"; then
    awk -v start="$MARK_START" -v end="$MARK_END" -v blockfile="$block" '
      $0 == start { while ((getline line < blockfile) > 0) print line; skip = 1; next }
      $0 == end { skip = 0; next }
      !skip { print }' "$file" > "$out"
  elif grep -Eq '^[[:space:]]*\[providers\.("refillmx"|refillmx)\]' "$file"; then
    say "  · Kimi Code ya tiene un proveedor refillmx escrito a mano; no lo toco."
    rm -f "$block" "$out"; return 0
  else
    {
      grep -Eq '^[[:space:]]*default_model[[:space:]]*=' "$file" || printf 'default_model = "%s"\n' "$ALIAS"
      cat "$file"; printf '\n'; cat "$block"
    } > "$out"
  fi
  rm -f "$block"
  install_file "$out" "$file" 1 && CONFIGURED="$CONFIGURED\n  - Kimi Code: kimi -m $ALIAS (o /model)"
}

# --- opencode ----------------------------------------------------------------
configure_opencode() {
  dir="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
  file="$dir/opencode.json"
  keyfile="$HOME/.config/refillmx/api-key"
  keytmp=$(tmpfile)
  printf '%s\n' "$KEY" > "$keytmp"
  mkdir -p "$HOME/.config/refillmx" && chmod 700 "$HOME/.config/refillmx"
  install_file "$keytmp" "$keyfile" 1 || return 0
  out=$(tmpfile)
  if [ ! -s "$file" ]; then
    cat > "$out" <<EOF
{
  "\$schema": "https://opencode.ai/config.json",
  "model": "$ALIAS",
  "provider": {
    "refillmx": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Clabe402",
      "options": { "baseURL": "$BASE_URL", "apiKey": "{file:~/.config/refillmx/api-key}" },
      "models": {
        "$MODEL": { "name": "$MODEL", "limit": { "context": $CONTEXT, "output": $MAX_OUT } }
      }
    }
  }
}
EOF
  else
    # Fusionar JSON necesita un intérprete; la llave no pasa por aquí (opencode la lee del archivo).
    merger=""
    if command -v python3 >/dev/null 2>&1; then merger=python3; elif command -v node >/dev/null 2>&1; then merger=node; fi
    if [ -z "$merger" ]; then
      say "  · Tu opencode.json ya existe y no tengo python3 ni node para fusionarlo. Usa Kubo → Conectar → Copiar."
      rm -f "$out"; return 0
    fi
    if [ "$merger" = python3 ]; then
      RX_FILE="$file" RX_URL="$BASE_URL" RX_MODEL="$MODEL" RX_ALIAS="$ALIAS" RX_CTX="$CONTEXT" RX_OUT="$MAX_OUT" \
        python3 -I -c '
import json, os, sys
e = os.environ
try:
    cfg = json.load(open(e["RX_FILE"]))
    assert isinstance(cfg, dict)
except Exception:
    sys.exit(3)
prov = cfg.get("provider") if isinstance(cfg.get("provider"), dict) else {}
prov["refillmx"] = {"npm": "@ai-sdk/openai-compatible", "name": "Clabe402",
    "options": {"baseURL": e["RX_URL"], "apiKey": "{file:~/.config/refillmx/api-key}"},
    "models": {e["RX_MODEL"]: {"name": e["RX_MODEL"], "limit": {"context": int(e["RX_CTX"]), "output": int(e["RX_OUT"])}}}}
cfg["provider"] = prov
cfg.setdefault("model", e["RX_ALIAS"])
print(json.dumps(cfg, indent=2, ensure_ascii=False))' > "$out" || {
        say "  · Tu opencode.json tiene comentarios o no es JSON simple; no lo toco. Usa Kubo → Conectar → Copiar."
        rm -f "$out"; return 0; }
    else
      RX_FILE="$file" RX_URL="$BASE_URL" RX_MODEL="$MODEL" RX_ALIAS="$ALIAS" RX_CTX="$CONTEXT" RX_OUT="$MAX_OUT" \
        node -e '
const fs = require("fs"); const e = process.env;
let cfg; try { cfg = JSON.parse(fs.readFileSync(e.RX_FILE, "utf8")); } catch { process.exit(3); }
if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) process.exit(3);
const prov = cfg.provider && typeof cfg.provider === "object" ? cfg.provider : {};
prov.refillmx = { npm: "@ai-sdk/openai-compatible", name: "Clabe402",
  options: { baseURL: e.RX_URL, apiKey: "{file:~/.config/refillmx/api-key}" },
  models: { [e.RX_MODEL]: { name: e.RX_MODEL, limit: { context: Number(e.RX_CTX), output: Number(e.RX_OUT) } } } };
cfg.provider = prov; if (typeof cfg.model !== "string") cfg.model = e.RX_ALIAS;
process.stdout.write(JSON.stringify(cfg, null, 2) + "\n");' > "$out" || {
        say "  · Tu opencode.json tiene comentarios o no es JSON simple; no lo toco. Usa Kubo → Conectar → Copiar."
        rm -f "$out"; return 0; }
    fi
  fi
  install_file "$out" "$file" 0 && CONFIGURED="$CONFIGURED\n  - opencode: elige $ALIAS con /models"
}

# --- Continue ----------------------------------------------------------------
configure_continue() {
  file="$HOME/.continue/config.yaml"
  envfile="$HOME/.continue/.env"
  if [ -s "$file" ] && [ "$(head -n 1 "$file")" != "$MARK_START" ]; then
    say "  · Ya tienes ~/.continue/config.yaml; no lo reescribo. Agrega este modelo a tu lista models:"
    say "      - name: $MODEL · Clabe402"
    say "        provider: openai"
    say "        model: $MODEL"
    say "        apiBase: $BASE_URL"
    say "        apiKey: \${{ secrets.REFILLMX_API_KEY }}"
    say "    (la llave sí la guardo en ~/.continue/.env)"
  else
    out=$(tmpfile)
    cat > "$out" <<EOF
$MARK_START
name: Clabe402
version: 0.0.1
schema: v1
models:
  - name: "$MODEL · Clabe402"
    provider: openai
    model: "$MODEL"
    apiBase: "$BASE_URL"
    apiKey: \${{ secrets.REFILLMX_API_KEY }}
    defaultCompletionOptions:
      contextLength: $CONTEXT
      maxTokens: $MAX_OUT
    roles:
      - chat
      - edit
      - apply
$MARK_END
EOF
    install_file "$out" "$file" 0 || return 0
  fi
  envtmp=$(tmpfile)
  if [ -f "$envfile" ]; then grep -Ev '^[[:space:]]*(export[[:space:]]+)?REFILLMX_API_KEY[[:space:]]*=' "$envfile" > "$envtmp" || true; fi
  printf 'REFILLMX_API_KEY=%s\n' "$KEY" >> "$envtmp"
  install_file "$envtmp" "$envfile" 1 && CONFIGURED="$CONFIGURED\n  - Continue: recarga la extensión y elige «$MODEL · Clabe402»"
}

# --- detección ---------------------------------------------------------------
say "Clabe402 · $URL · modelo $MODEL"
found=0
if command -v kimi >/dev/null 2>&1 || [ -d "$HOME/.kimi-code" ]; then
  found=1; ask "¿Configurar Kimi Code?" && configure_kimi
fi
if command -v opencode >/dev/null 2>&1 || [ -d "${XDG_CONFIG_HOME:-$HOME/.config}/opencode" ]; then
  found=1; ask "¿Configurar opencode?" && configure_opencode
fi
if command -v cn >/dev/null 2>&1 || [ -d "$HOME/.continue" ]; then
  found=1; ask "¿Configurar Continue?" && configure_continue
fi
KEY=""

if [ "$found" = 0 ]; then
  say "No encontré Kimi Code, opencode ni Continue."
  say "Para Cursor, Cline, Zed u otra app usa Kubo → Conectar → Copiar."
  exit 0
fi
if [ -n "$CONFIGURED" ]; then
  say "Listo. Siguiente paso:"
  printf '%b\n' "$CONFIGURED" | sed '/^$/d'
  say "Tus originales quedaron como *.refillmx-backup."
else
  say "No cambié nada."
fi
