"""Clabe402 dedicated OpenAI-compatible vLLM server on Modal.

Serves an Apache 2.0 open-weights model (default: Qwen/Qwen3.6-35B-A3B-FP8)
with persistent Hugging Face / vLLM / FlashInfer caches, Bearer token
authentication via Modal Secret (`VLLM_API_KEY`), and a 5-minute scaledown
window to preserve free GPU credits.

Cold-start levers (read at deploy time from the local environment):
  MODAL_SCALEDOWN_SECONDS  idle seconds before the GPU scales to zero (default 300).
  MODAL_MIN_CONTAINERS     containers kept warm even when idle (default 0).
                           1 keeps an L40S running 24/7 (~USD 2/h, the USD 30
                           credit lasts ~15 h): only set it during a demo, then
                           redeploy with 0.
"""

from __future__ import annotations

import os
import subprocess
import threading
import time
import urllib.request

import modal

APP_NAME = os.environ.get("MODAL_APP_NAME", "refillmx-vllm")
MODEL_ID = os.environ.get("UPSTREAM_MODEL_ID", "Qwen/Qwen3.6-35B-A3B-FP8")
SERVED_MODEL_NAME = os.environ.get("SERVED_MODEL_NAME", MODEL_ID)
GPU_TYPE = os.environ.get("MODAL_GPU_TYPE", "L40S")
# qwen3_coder returns structured tool_calls; hermes leaks "<tool_call>" text into content on Qwen3.6.
TOOL_CALL_PARSER = os.environ.get("VLLM_TOOL_CALL_PARSER", "qwen3_coder")
# Vision stays on by default: --language-model-only skips the vision encoder (~80 s faster cold
# start, but image_url parts then fail upstream). Set VLLM_VISION_ENABLED=0 for a text-only deploy.
VISION_ENABLED = os.environ.get("VLLM_VISION_ENABLED", "1") == "1"
MAX_IMAGES_PER_PROMPT = os.environ.get("VLLM_MAX_IMAGES_PER_PROMPT", "4")
MAX_MODEL_LEN = os.environ.get("VLLM_MAX_MODEL_LEN", "16384")
# Qwen3.6-35B-A3B is a hybrid (Mamba-style) model: on an L40S only ~222 Mamba
# cache blocks fit after the weights, so vLLM's default of 256 seqs fails boot.
MAX_NUM_SEQS = os.environ.get("VLLM_MAX_NUM_SEQS", "64")
SECRET_NAME = os.environ.get("MODAL_SECRET_NAME", "refillmx-vllm-secret")
# Qwen3.6 thinks by default and, without a reasoning parser, its chain of
# thought lands in `content` and is billed. Thinking is off unless a request
# sends chat_template_kwargs {"enable_thinking": true}; when it is on, the
# parser moves it to `reasoning_content`.
REASONING_PARSER = os.environ.get("VLLM_REASONING_PARSER", "qwen3")
DEFAULT_CHAT_TEMPLATE_KWARGS = os.environ.get(
    "VLLM_DEFAULT_CHAT_TEMPLATE_KWARGS", '{"enable_thinking": false}'
)

VLLM_PORT = 8000
SCALEDOWN_WINDOW_SECONDS = int(os.environ.get("MODAL_SCALEDOWN_SECONDS", "300"))
MIN_CONTAINERS = int(os.environ.get("MODAL_MIN_CONTAINERS", "0"))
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
# FlashInfer JIT-builds its sampling kernels on first use (~75 s on L40S);
# persisting its cache skips that on later cold starts.
flashinfer_cache_vol = modal.Volume.from_name(
    "refillmx-flashinfer-cache", create_if_missing=True
)

app = modal.App(APP_NAME)


@app.function(
    image=vllm_image,
    gpu=GPU_TYPE,
    scaledown_window=SCALEDOWN_WINDOW_SECONDS,
    min_containers=MIN_CONTAINERS,
    timeout=REQUEST_TIMEOUT_SECONDS,
    volumes={
        "/root/.cache/huggingface": hf_cache_vol,
        "/root/.cache/vllm": vllm_cache_vol,
        "/root/.cache/flashinfer": flashinfer_cache_vol,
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
    if os.environ.get("VLLM_VISION_ENABLED", "1" if VISION_ENABLED else "0") == "1":
        cmd += ["--limit-mm-per-prompt", '{"image": ' + os.environ.get("VLLM_MAX_IMAGES_PER_PROMPT", MAX_IMAGES_PER_PROMPT) + "}"]
    else:
        cmd += ["--language-model-only"]
    reasoning_parser = os.environ.get("VLLM_REASONING_PARSER", REASONING_PARSER)
    if reasoning_parser:
        cmd += ["--reasoning-parser", reasoning_parser]
    template_kwargs = os.environ.get(
        "VLLM_DEFAULT_CHAT_TEMPLATE_KWARGS", DEFAULT_CHAT_TEMPLATE_KWARGS
    )
    if template_kwargs:
        cmd += ["--default-chat-template-kwargs", template_kwargs]

    env = {
        **os.environ,
        # Triton (MoE/GDN kernels, ~65 s) and Inductor JIT caches default to
        # the container's ephemeral disk; keep them on the persistent volume.
        "TRITON_CACHE_DIR": "/root/.cache/vllm/triton",
        "TORCHINDUCTOR_CACHE_DIR": "/root/.cache/vllm/inductor",
    }
    print("Starting vLLM server:", " ".join(cmd[:8]), f"(gpu={GPU_TYPE})", flush=True)
    subprocess.Popen(cmd, env=env)
    threading.Thread(target=_commit_caches_when_ready, daemon=True).start()


def _commit_caches_when_ready() -> None:
    """Persist the JIT caches as soon as vLLM is up, so the next cold start reuses them."""
    deadline = time.monotonic() + STARTUP_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{VLLM_PORT}/health", timeout=5):
                break
        except Exception:
            time.sleep(5)
    else:
        return
    for vol in (vllm_cache_vol, flashinfer_cache_vol):
        try:
            vol.commit()
        except Exception as exc:  # best effort: Modal also commits on exit
            print("Cache commit failed:", exc, flush=True)
    print("JIT caches committed to volumes.", flush=True)
