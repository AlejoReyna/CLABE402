"""RefillMX dedicated OpenAI-compatible vLLM server on Modal.

Serves an Apache 2.0 open-weights model (default: Qwen/Qwen3.6-35B-A3B-FP8)
with persistent Hugging Face / vLLM caches, Bearer token authentication via
Modal Secret (`VLLM_API_KEY`), and a 5-minute scaledown window to preserve
free GPU credits.
"""

from __future__ import annotations

import os
import subprocess

import modal

APP_NAME = os.environ.get("MODAL_APP_NAME", "refillmx-vllm")
MODEL_ID = os.environ.get("UPSTREAM_MODEL_ID", "Qwen/Qwen3.6-35B-A3B-FP8")
SERVED_MODEL_NAME = os.environ.get("SERVED_MODEL_NAME", MODEL_ID)
GPU_TYPE = os.environ.get("MODAL_GPU_TYPE", "L40S")
TOOL_CALL_PARSER = os.environ.get("VLLM_TOOL_CALL_PARSER", "hermes")
MAX_MODEL_LEN = os.environ.get("VLLM_MAX_MODEL_LEN", "16384")
# Qwen3.6-35B-A3B is a hybrid (Mamba-style) model: on an L40S only ~222 Mamba
# cache blocks fit after the weights, so vLLM's default of 256 seqs fails boot.
MAX_NUM_SEQS = os.environ.get("VLLM_MAX_NUM_SEQS", "64")
SECRET_NAME = os.environ.get("MODAL_SECRET_NAME", "refillmx-vllm-secret")

VLLM_PORT = 8000
SCALEDOWN_WINDOW_SECONDS = 300
STARTUP_TIMEOUT_SECONDS = 10 * 60
REQUEST_TIMEOUT_SECONDS = 10 * 60

vllm_image = (
    modal.Image.from_registry(
        "nvidia/cuda:12.8.0-devel-ubuntu22.04",
        add_python="3.12",
    )
    .entrypoint([])
    .pip_install(
        "vllm>=0.8.5",
        "huggingface-hub>=0.30.0",
        "hf-transfer>=0.1.9",
    )
    .env(
        {
            "HF_HUB_ENABLE_HF_TRANSFER": "1",
            "HF_HOME": "/root/.cache/huggingface",
            "VLLM_CACHE_ROOT": "/root/.cache/vllm",
        }
    )
)

hf_cache_vol = modal.Volume.from_name("refillmx-hf-cache", create_if_missing=True)
vllm_cache_vol = modal.Volume.from_name("refillmx-vllm-cache", create_if_missing=True)

app = modal.App(APP_NAME)


@app.function(
    image=vllm_image,
    gpu=GPU_TYPE,
    scaledown_window=SCALEDOWN_WINDOW_SECONDS,
    timeout=REQUEST_TIMEOUT_SECONDS,
    volumes={
        "/root/.cache/huggingface": hf_cache_vol,
        "/root/.cache/vllm": vllm_cache_vol,
    },
    secrets=[modal.Secret.from_name(SECRET_NAME)],
)
@modal.concurrent(max_inputs=32)
@modal.web_server(port=VLLM_PORT, startup_timeout=STARTUP_TIMEOUT_SECONDS)
def serve() -> None:
    """Launch the OpenAI-compatible vLLM HTTP server."""
    api_key = os.environ.get("VLLM_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError(
            f"Missing VLLM_API_KEY in Modal secret '{SECRET_NAME}'."
        )

    model_id = os.environ.get("UPSTREAM_MODEL_ID", MODEL_ID)
    served_name = os.environ.get("SERVED_MODEL_NAME", SERVED_MODEL_NAME)
    tool_parser = os.environ.get("VLLM_TOOL_CALL_PARSER", TOOL_CALL_PARSER)
    max_model_len = os.environ.get("VLLM_MAX_MODEL_LEN", MAX_MODEL_LEN)
    max_num_seqs = os.environ.get("VLLM_MAX_NUM_SEQS", MAX_NUM_SEQS)

    cmd = [
        "vllm",
        "serve",
        model_id,
        "--served-model-name",
        served_name,
        "--host",
        "0.0.0.0",
        "--port",
        str(VLLM_PORT),
        "--api-key",
        api_key,
        "--max-model-len",
        str(max_model_len),
        "--max-num-seqs",
        str(max_num_seqs),
        "--enable-auto-tool-choice",
        "--tool-call-parser",
        tool_parser,
        "--gpu-memory-utilization",
        "0.92",
    ]

    print("Starting vLLM server:", " ".join(cmd[:8]), f"(gpu={GPU_TYPE})", flush=True)
    subprocess.Popen(cmd)
