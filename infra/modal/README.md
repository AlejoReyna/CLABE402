# Clabe402 · Servidor de inferencia vLLM en Modal

Despliega un servidor OpenAI-compatible (`/v1/chat/completions`, `/v1/models`, `/health`) sobre infraestructura propia en [Modal](https://modal.com) ejecutando **vLLM** con un modelo de pesos abiertos bajo licencia **Apache 2.0** (`Qwen/Qwen3.6-35B-A3B-FP8` por defecto).

## Características de operación

- **Modelo por defecto:** `Qwen/Qwen3.6-35B-A3B-FP8` (Apache 2.0) en GPU `L40S`.
- **Caché persistente:** Dos volúmenes `modal.Volume` (`refillmx-hf-cache` y `refillmx-vllm-cache`) persisten los pesos de Hugging Face y la caché de compilación de vLLM para acelerar los arranques en frío (*cold start*) tras el primer despliegue.
- **Caché de kernels JIT:** Triton e Inductor se guardan en `refillmx-vllm-cache` y FlashInfer en `refillmx-flashinfer-cache`; el servidor hace `commit` de los volúmenes en cuanto vLLM responde `/health`. Nota histórica: con `--language-model-only` (sin encoder de visión) el arranque en frío bajó de ~242 s a ~116 s medidos en L40S. La visión ahora está activa por defecto (`VLLM_VISION_ENABLED=1`, `--limit-mm-per-prompt '{"image":4}'`); pon `VLLM_VISION_ENABLED=0` al desplegar si prefieres el arranque rápido sin imágenes (~80 s menos).
- **Sin razonamiento por defecto:** `--default-chat-template-kwargs '{"enable_thinking": false}'` evita que Qwen3.6 escriba su cadena de pensamiento (y la cobre). Si una petición pide `enable_thinking: true` (el gateway lo hace solo con `reasoning_effort` medium/high/xhigh), `--reasoning-parser qwen3` la manda a `reasoning_content` y deja `content` limpio.
- **Control de presupuesto:** `scaledown_window=300` apaga la GPU automáticamente tras 5 minutos de inactividad para cuidar el crédito gratuito de $30 USD. Se ajusta al desplegar con `MODAL_SCALEDOWN_SECONDS`. Para una demo sin arranque en frío, `MODAL_MIN_CONTAINERS=1 modal deploy infra/modal/vllm_server.py` deja una GPU encendida todo el tiempo (~USD 2/h en L40S: el crédito de USD 30 dura ~15 h); al terminar, vuelve a desplegar sin esa variable.
- **Seguridad:** Todas las rutas `/v1/*` exigen `Authorization: Bearer <VLLM_API_KEY>` cargado desde un `modal.Secret`.
- **Compatibilidad OpenAI:** Habilita `--enable-auto-tool-choice` con parser `qwen3_coder` (con `hermes`, Qwen3.6 devuelve las llamadas como texto `<tool_call>` en `content`) y soporta `stream_options: { "include_usage": true }` de forma nativa en vLLM para la facturación exacta en MXN del gateway.

## Despliegue paso a paso

### 1. Instalar y autenticar Modal CLI

```bash
pip install modal
modal setup
```

### 2. Crear el secreto con tu API key privada

Genera una llave aleatoria (no la guardes en Git) y créala como secreto en Modal:

```bash
VLLM_KEY="vllm-$(openssl rand -hex 24)"
modal secret create refillmx-vllm-secret VLLM_API_KEY="$VLLM_KEY"
```

### 3. Desplegar el servidor vLLM

```bash
modal deploy infra/modal/vllm_server.py
```

Modal imprimirá la URL pública HTTPS del servicio, por ejemplo:

```text
https://<tu-workspace>--refillmx-vllm-serve.modal.run
```

### 4. Verificar el endpoint

El primer arranque descarga los pesos al volumen persistente (puede tardar algunos minutos). Los arranques posteriores leen desde `refillmx-hf-cache`.

```bash
export MODAL_URL="https://<tu-workspace>--refillmx-vllm-serve.modal.run"

# Healthcheck
curl -fsS "$MODAL_URL/health"

# Catálogo de modelos
curl -fsS "$MODAL_URL/v1/models" \
  -H "Authorization: Bearer $VLLM_KEY"

# Chat completion con streaming e include_usage
curl -fsS "$MODAL_URL/v1/chat/completions" \
  -H "Authorization: Bearer $VLLM_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "Qwen/Qwen3.6-35B-A3B-FP8",
    "messages": [{"role": "user", "content": "Hola"}],
    "max_tokens": 64,
    "stream": true,
    "stream_options": {"include_usage": true}
  }'
```

### 5. Conectar con Clabe402 API

Configura las siguientes variables en el entorno del gateway (`apps/api` o despliegue en Lightsail):

```env
UPSTREAM_LLM_BASE_URL=https://<tu-workspace>--refillmx-vllm-serve.modal.run/v1
UPSTREAM_LLM_API_KEY=<tu-VLLM_API_KEY>
UPSTREAM_MODEL_ID=Qwen/Qwen3.6-35B-A3B-FP8
UPSTREAM_TIMEOUT_MS=180000
# Contexto de identidad inyectado al modelo (ver domain/identity.ts):
INFERENCE_PROVIDER=Modal
GPU_MODEL=NVIDIA L40S 48 GB
UPSTREAM_VISION_ENABLED=1
WEB_SEARCH_ENABLED=1
# WEB_SEARCH_API_KEY=<opcional: Tavily; sin llave se usa DuckDuckGo>
```

## Opción de cold start más rápido (GPU `L4` o `A10G`)

Si el arranque en frío de `Qwen/Qwen3.6-35B-A3B-FP8` en `L40S` supera los 2 minutos en tus pruebas, puedes desplegar un modelo Apache 2.0 más ligero en una GPU `L4` o `A10G` pasando las variables de entorno al desplegar:

```bash
UPSTREAM_MODEL_ID="Qwen/Qwen3-8B" \
MODAL_GPU_TYPE="L4" \
modal deploy infra/modal/vllm_server.py
```

También funciona con `MODAL_GPU_TYPE="A10G"` (por ejemplo, `Qwen/Qwen2.5-7B-Instruct` o `Qwen/Qwen3-8B`). Solo actualiza `UPSTREAM_MODEL_ID` en el gateway para que coincida con el modelo desplegado.
