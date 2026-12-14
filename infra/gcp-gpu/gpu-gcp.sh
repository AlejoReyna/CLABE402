#!/usr/bin/env bash
# GPUs propias en Google Cloud Run para los modelos Pro (Nemotron 3.5 Super) y Mini (Gemma 4 26B).
# Escalan a cero: solo cobran mientras están prendidas (arranque + uso + ~15 min sin uso).
# Se corre desde Cloud Shell o una terminal con gcloud y la cuenta/proyecto correctos.
#
#   ./infra/gcp-gpu/gpu-gcp.sh preparar      # APIs, bucket, cuenta de servicio, llave de vLLM
#   ./infra/gcp-gpu/gpu-gcp.sh pesos         # copia pesos de Hugging Face al bucket (Cloud Run Job, sin GPU)
#   ./infra/gcp-gpu/gpu-gcp.sh desplegar pro|mini
#   ./infra/gcp-gpu/gpu-gcp.sh probar pro|mini
#   ./infra/gcp-gpu/gpu-gcp.sh json          # imprime UPSTREAM_EXTRA_MODELS para el gateway
#   ./infra/gcp-gpu/gpu-gcp.sh contexto mini 131072 [etiqueta]   # con etiqueta crea una revisión sin tráfico público
set -euo pipefail

PROJECT="${PROJECT:-$(gcloud config get-value project 2>/dev/null)}"
REGION="${REGION:-us-central1}"
BUCKET="${BUCKET:-clabe402-modelos-${PROJECT}}"
SA_NAME="clabe402-vllm"
SA="${SA_NAME}@${PROJECT}.iam.gserviceaccount.com"
VLLM_IMAGE="${VLLM_IMAGE:-vllm/vllm-openai:v0.34.0}"
KEY_SECRET="clabe402-vllm-api-key"

PRO_MODEL="nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-NVFP4"
PRO_SERVICE="clabe402-pro"
PRO_CTX="${PRO_CTX:-65536}"
MINI_MODEL="nvidia/Gemma-4-26B-A4B-NVFP4"
MINI_SERVICE="clabe402-mini"
MINI_CTX="${MINI_CTX:-65536}"
# "0.5" = media RTX PRO 6000 (48 GB, Preview). Si Google no la da: MINI_GPU=1.
MINI_GPU="${MINI_GPU:-0.5}"

say() { printf '\n== %s\n' "$*"; }
key() { gcloud secrets versions access latest --secret "$KEY_SECRET" --project "$PROJECT"; }
url() { gcloud run services describe "$1" --region "$REGION" --project "$PROJECT" --format 'value(status.url)'; }

preparar() {
  say "Proyecto $PROJECT, región $REGION"
  gcloud services enable run.googleapis.com storage.googleapis.com secretmanager.googleapis.com \
    artifactregistry.googleapis.com --project "$PROJECT"
  gcloud storage buckets describe "gs://$BUCKET" --project "$PROJECT" >/dev/null 2>&1 \
    || gcloud storage buckets create "gs://$BUCKET" --location "$REGION" --uniform-bucket-level-access --project "$PROJECT"
  gcloud iam service-accounts describe "$SA" --project "$PROJECT" >/dev/null 2>&1 \
    || gcloud iam service-accounts create "$SA_NAME" --display-name "vLLM Clabe402" --project "$PROJECT"
  gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member "serviceAccount:$SA" \
    --role roles/storage.objectAdmin --project "$PROJECT" >/dev/null
  if ! gcloud secrets describe "$KEY_SECRET" --project "$PROJECT" >/dev/null 2>&1; then
    openssl rand -hex 32 | tr -d '\n' | gcloud secrets create "$KEY_SECRET" --data-file=- --project "$PROJECT"
  fi
  gcloud secrets add-iam-policy-binding "$KEY_SECRET" --member "serviceAccount:$SA" \
    --role roles/secretmanager.secretAccessor --project "$PROJECT" >/dev/null
  say "Listo. Cuota de GPU de Cloud Run: revísala en IAM y administración → Cuotas (Cloud Run Admin API, $REGION)."
}

# Un Cloud Run Job (solo CPU) baja cada modelo de Hugging Face directo al bucket montado con Cloud Storage FUSE.
pesos() {
  for pair in "pro:$PRO_MODEL" "mini:$MINI_MODEL"; do
    name="${pair%%:*}"; model="${pair#*:}"
    job="clabe402-pesos-$name"
    say "Copiando $model → gs://$BUCKET/$model"
    gcloud run jobs deploy "$job" --region "$REGION" --project "$PROJECT" \
      --image python:3.12-slim --service-account "$SA" --cpu 8 --memory 32Gi --task-timeout 3600 --max-retries 1 \
      --add-volume name=modelos,type=cloud-storage,bucket="$BUCKET" --add-volume-mount volume=modelos,mount-path=/modelos \
      --set-env-vars HF_HUB_ENABLE_HF_TRANSFER=1${HF_TOKEN:+,HF_TOKEN=$HF_TOKEN} \
      --command bash --args "-c,pip install -q 'huggingface_hub[hf_transfer]' && hf download $model --local-dir /modelos/$model --max-workers 4 && echo LISTO"
    gcloud run jobs execute "$job" --region "$REGION" --project "$PROJECT" --async
  done
  say "Avance: gcloud run jobs executions list --region $REGION ; tamaño: gcloud storage du -s gs://$BUCKET/<modelo>"
}

desplegar() {
  local which="$1" service model ctx gpu cpu mem args
  case "$which" in
    pro)
      service="$PRO_SERVICE"; model="$PRO_MODEL"; ctx="$PRO_CTX"; gpu=1; cpu=20; mem=80Gi
      # Agente programador: sin visión para dejar memoria al contexto; parsers de la receta oficial de vLLM.
      args="--model=gs://$BUCKET/$model;--served-model-name=$model;--trust-remote-code;--language-model-only"
      args+=";--max-model-len=$ctx;--max-num-seqs=8;--kv-cache-dtype=fp8;--gpu-memory-utilization=0.95"
      args+=";--max-num-batched-tokens=8192;--block-size=64;--mamba-backend=flashinfer"
      args+=";--speculative-config={\"method\":\"mtp\",\"num_speculative_tokens\":3}"
      args+=";--enable-auto-tool-choice;--tool-call-parser=qwen3_coder;--reasoning-parser=nemotron_v3"
      ;;
    mini)
      service="$MINI_SERVICE"; model="$MINI_MODEL"; ctx="$MINI_CTX"; gpu="$MINI_GPU"
      if [ "$gpu" = "1" ]; then cpu=20; mem=80Gi; else cpu=10; mem=40Gi; fi
      args="--model=gs://$BUCKET/$model;--served-model-name=$model;--max-model-len=$ctx;--max-num-seqs=16"
      args+=";--kv-cache-dtype=fp8;--gpu-memory-utilization=0.92;--limit-mm-per-prompt={\"image\":4}"
      args+=";--enable-auto-tool-choice;--tool-call-parser=gemma4;--reasoning-parser=gemma4"
      ;;
    *) echo "Uso: $0 desplegar pro|mini" >&2; exit 2 ;;
  esac
  args+=";--load-format=runai_streamer;--model-loader-extra-config={\"concurrency\":32};--port=8080;--host=0.0.0.0"
  local gc=(gcloud)
  [ "$gpu" != "1" ] && gc=(gcloud beta)
  say "Desplegando $service ($model, contexto $ctx, GPU $gpu)"
  "${gc[@]}" run deploy "$service" --region "$REGION" --project "$PROJECT" --image "$VLLM_IMAGE" \
    --service-account "$SA" --gpu "$gpu" --gpu-type nvidia-rtx-pro-6000 --no-gpu-zonal-redundancy \
    --cpu "$cpu" --memory "$mem" --no-cpu-throttling --min-instances 0 --max-instances 1 --concurrency 16 \
    --timeout 3600 --port 8080 --allow-unauthenticated --execution-environment gen2 \
    --set-secrets "VLLM_API_KEY=$KEY_SECRET:latest" \
    --startup-probe "httpGet.path=/health,httpGet.port=8080,initialDelaySeconds=30,periodSeconds=10,timeoutSeconds=5,failureThreshold=48" \
    --args "^;^$args"
  say "URL: $(url "$service")/v1"
}

probar() {
  local service model
  case "$1" in pro) service="$PRO_SERVICE"; model="$PRO_MODEL" ;; mini) service="$MINI_SERVICE"; model="$MINI_MODEL" ;; esac
  local base; base="$(url "$service")"
  say "Despertando $service (puede tardar 2–5 min en frío)"
  local t0=$SECONDS
  until curl -sf -m 10 "$base/health" >/dev/null; do sleep 5; [ $((SECONDS - t0)) -gt 600 ] && { echo "No respondió en 10 min"; exit 1; }; done
  say "Listo en $((SECONDS - t0)) s. Primera respuesta:"
  curl -s "$base/v1/chat/completions" -H "Authorization: Bearer $(key)" -H 'Content-Type: application/json' \
    -d "{\"model\":\"$model\",\"messages\":[{\"role\":\"user\",\"content\":\"Di hola en una frase.\"}],\"max_tokens\":64}" \
    | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["choices"][0]["message"]["content"], r.get("usage"))'
}

json() {
  local k; k="$(key)"
  python3 - "$(url "$PRO_SERVICE")" "$(url "$MINI_SERVICE")" "$k" "$PRO_CTX" "$MINI_CTX" "$PRO_MODEL" "$MINI_MODEL" "$MINI_GPU" <<'PY'
import json, sys
pro, mini, key, pctx, mctx, pm, mm, mgpu = sys.argv[1:]
print(json.dumps([
  {"id": "nemotron-3.5-super", "label": "Pro · Nemotron 3.5 Super", "upstream": pm, "baseUrl": pro + "/v1", "apiKey": key,
   "inputUsd": "0.80", "outputUsd": "2.40", "maxContext": int(pctx), "vision": False,
   "gpu": "NVIDIA RTX PRO 6000 96 GB", "region": "us-central1"},
  {"id": "gemma-4-26b", "label": "Mini · Gemma 4 26B", "upstream": mm, "baseUrl": mini + "/v1", "apiKey": key,
   "inputUsd": "0.20", "outputUsd": "0.60", "maxContext": int(mctx), "vision": True,
   "gpu": "NVIDIA RTX PRO 6000" + (" (½) 48 GB" if mgpu != "1" else " 96 GB"), "region": "us-central1"},
], separators=(",", ":")))
PY
}

contexto() {
  local service tokens="$2" tag="${3:-}" args
  case "$1" in
    pro) service="$PRO_SERVICE" ;;
    mini) service="$MINI_SERVICE" ;;
    *) echo "Uso: $0 contexto pro|mini tokens [etiqueta]" >&2; return 2 ;;
  esac
  [[ "$tokens" =~ ^[0-9]+$ && "$tokens" -gt 0 ]] || { echo "Contexto inválido" >&2; return 2; }
  args="$(gcloud run services describe "$service" --region "$REGION" --project "$PROJECT" \
    --format=json | python3 -c '
import json, sys
service = json.load(sys.stdin)
traffic = service["status"]["traffic"]
active = next((item for item in traffic if item.get("percent") == 100), None)
if not active or active["revisionName"] != service["status"]["latestCreatedRevisionName"]:
    sys.exit("La revisión de la plantilla no recibe el 100% del tráfico. Revisa las revisiones antes de repetir el cambio.")
args = service["spec"]["template"]["spec"]["containers"][0]["args"]
if sum(a.startswith("--max-model-len=") for a in args) != 1 or any("~" in a for a in args):
    sys.exit("No se encontró un argumento --max-model-len editable.")
print("^~^" + "~".join("--max-model-len=" + sys.argv[1] if a.startswith("--max-model-len=") else a for a in args))
' "$tokens")"
  local update=(gcloud run services update "$service" --region "$REGION" --project "$PROJECT" --args "$args")
  if [[ -n "$tag" ]]; then
    update+=(--no-traffic --tag "$tag" --revision-suffix "$tag" --min-instances 0 --max-instances 1)
  fi
  "${update[@]}"
}

cmd="${1:-}"; shift || true
case "$cmd" in
  preparar|pesos|json) "$cmd" ;;
  desplegar|probar) "$cmd" "${1:?pro o mini}" ;;
  contexto) contexto "${1:?pro o mini}" "${2:?tokens}" "${3:-}" ;;
  *) sed -n 2,12p "$0"; exit 2 ;;
esac
