#!/usr/bin/env python3
"""
Clabe402 · configuración de referencia: Gemma 4 26B (Mini) + Qwen3 1.7B (Nano)
en la misma media RTX PRO 6000 (Cloud Run, us-central1).

No despliega por sí solo: imprime JSON para revisión humana o pipelines.
Producción (dic 2026): solo Gemma; activar dual solo con cambio explícito.
"""
from __future__ import annotations

import json
import sys

REGION = "us-central1"
GPU_FRACTION = 0.5
GPU_TYPE = "nvidia-rtx-pro-6000"

MODELS = {
    "mini": {
        "commercial": "Clabe402 Mini",
        "catalog_id": "gemma-4-26b",
        "upstream": "nvidia/Gemma-4-26B-A4B-NVFP4",
        "vram_gib_budget": 32.40,
        "max_model_len": 65536,
        "max_num_seqs": 8,
        "gpu_memory_utilization": 0.68,
        "service_suffix": "mini",
    },
    "nano": {
        "commercial": "Clabe402 Nano",
        "catalog_id": "qwen3-1.7b",
        "upstream": "Qwen/Qwen3-1.7B",
        "vram_gib_budget": 10.01,
        "max_model_len": 16384,
        "max_num_seqs": 4,
        "gpu_memory_utilization": 0.21,
        "service_suffix": "nano",
    },
}

VALIDATION = {
    "joint_cold_start_seconds": 701,
    "vram_unallocated_pct_approx": 11,
    "production_dec_2026": "single_gemma_only",
    "nano_public_gateway": False,
}


def vllm_args(m: dict) -> str:
    parts = [
        f"--model=gs://BUCKET/{m['upstream']}",
        f"--served-model-name={m['upstream']}",
        f"--max-model-len={m['max_model_len']}",
        f"--max-num-seqs={m['max_num_seqs']}",
        f"--gpu-memory-utilization={m['gpu_memory_utilization']}",
        "--port=8080",
        "--host=0.0.0.0",
    ]
    return ";".join(parts)


def main() -> None:
    out = {
        "region": REGION,
        "gpu_fraction": GPU_FRACTION,
        "gpu_type": GPU_TYPE,
        "models": MODELS,
        "vllm_args": {k: vllm_args(v) for k, v in MODELS.items()},
        "validation": VALIDATION,
    }
    json.dump(out, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()