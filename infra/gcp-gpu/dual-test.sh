#!/usr/bin/env bash
# Smoke de dos endpoints vLLM (Mini y Nano). Solo lectura; no modifica Cloud Run.
#   MINI_BASE_URL=https://... NANO_BASE_URL=https://... VLLM_API_KEY=... ./infra/gcp-gpu/dual-test.sh
set -euo pipefail

MINI_BASE_URL="${MINI_BASE_URL:?MINI_BASE_URL requerida}"
NANO_BASE_URL="${NANO_BASE_URL:?NANO_BASE_URL requerida}"
MINI_MODEL="${MINI_MODEL:-nvidia/Gemma-4-26B-A4B-NVFP4}"
NANO_MODEL="${NANO_MODEL:-Qwen/Qwen3-1.7B}"
KEY="${VLLM_API_KEY:?VLLM_API_KEY}"

probe() {
  local name="$1" base="$2" model="$3"
  echo "== $name $base"
  curl -sf -m 15 "${base%/}/health" >/dev/null
  curl -s "${base%/}/v1/chat/completions" \
    -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
    -d "{\"model\":\"$model\",\"messages\":[{\"role\":\"user\",\"content\":\"Di OK en una palabra.\"}],\"max_tokens\":8}" \
    | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["choices"][0]["message"]["content"][:80])'
}

probe "Mini" "$MINI_BASE_URL" "$MINI_MODEL"
probe "Nano" "$NANO_BASE_URL" "$NANO_MODEL"
echo "OK dual-test"