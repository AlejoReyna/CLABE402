#!/usr/bin/env bash
# Receta de piloto local a la VM. No instalar en el gateway ni en la Mac.
set -euo pipefail
metadata=http://metadata.google.internal/computeMetadata/v1/instance
read_metadata() {
  curl -fsS --noproxy '*' --max-time 3 -H 'Metadata-Flavor: Google' "$metadata/$1"
}
# Terraform SIEMPRE deja la plantilla bloqueada. No hay orden de alta.
[[ "$(read_metadata attributes/activation)" == "isolated-pilot" ]] || exit 1
[[ "$(read_metadata machine-type)" == */machineTypes/g2-standard-4 ]]
[[ "$(read_metadata zone)" == */zones/us-east4-[abc] ]]
[[ "$(read_metadata scheduling/preemptible)" == TRUE ]]
[[ "$(nvidia-smi --query-gpu=name --format=csv,noheader)" == "NVIDIA L4" ]]
# vLLM 0.34.0 linux/amd64, pesos INT4. No reenviar puertos a la red.
image=vllm/vllm-openai@sha256:cf5b2fdd087eb4f6d261736967cc5cde974bd22ff4df50365f8fa419b6b4c484
model=xbill9/gemma-4-26B-A4B-it-qat-q4_0-w4a16-ct
revision=2096d38dad51a19b8e982b44241c47102a8bbb00
docker run -d --rm --name mini-pilot --gpus all --shm-size=2g \
  -p 127.0.0.1:8000:8000 -e VLLM_NO_USAGE_STATS=1 -e HF_HUB_DISABLE_TELEMETRY=1 \
  "$image" --model "$model" --revision "$revision" --tokenizer-revision "$revision" \
  --served-model-name gemma-4-26b --max-model-len 2048 --max-num-seqs 1 \
  --limit-mm-per-prompt '{"image":0,"audio":0,"video":0}' --enable-auto-tool-choice --tool-call-parser gemma4
for ((i=0; i<150; i++)); do
  if [[ "$(curl -fsS --max-time 2 http://127.0.0.1:8000/v1/models)" == *gemma-4-26b* ]]; then
    echo "Mini listo en loopback"
    exit 0
  fi
  sleep 5
done
docker stop mini-pilot
exit 1
