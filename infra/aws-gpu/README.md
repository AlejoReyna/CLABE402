# Clabe402 · GPU propia en AWS (EC2 + vLLM)

Sirve el mismo modelo que `infra/modal/` (Qwen3.6-35B-A3B FP8, Apache 2.0), con un cambio: el parser de herramientas es `qwen3_coder` (con `hermes`, Qwen3.6 devuelve las llamadas a herramientas como texto `<tool_call>` en `content`) en una instancia **EC2 g6e.xlarge** (1× NVIDIA L40S de 48 GB, 4 vCPU, 32 GB RAM) en `us-east-2`. Es infraestructura nuestra: la GPU, el disco con los pesos y la llave viven en nuestra cuenta de AWS. Modal queda como respaldo.

```
App / Kubo / CLI ──HTTPS──▶ Gateway (Lightsail "refillmx") ──HTTPS + Bearer──▶ Caddy :443 ──▶ vLLM :8000 (solo localhost) ──▶ L40S
                                                                 https://<ip-con-guiones>.sslip.io/v1
```

| Pieza | Qué es |
|---|---|
| `gpu.sh` | Lanza, prende, apaga, cambia de modelo y da las variables del gateway. Usa tu AWS CLI local. |
| `user-data.sh` | Lo ejecuta la instancia al nacer: instala vLLM (Docker), Caddy (HTTPS automático) y el auto-apagado. |
| SSM Parameter Store `/refillmx/refillmx-gpu/*` | `api-key` (SecureString), `config` (modelo y flags de vLLM), `host` (dominio sslip.io), `hf-token` opcional. |

## Costo

| Concepto | Precio aprox. | Cuándo cobra |
|---|---|---|
| g6e.xlarge on-demand | ~USD 1.86/h | solo encendida |
| Disco gp3 200 GB (la AMI ocupa ~60 GB, la imagen de vLLM ~25 GB y cada modelo 15-40 GB) | ~USD 16/mes | siempre, aunque esté apagada |
| Elastic IP | ~USD 3.6/mes | siempre |

Con los créditos (USD 200, vencen dic 2027) alcanzan ~100 h de GPU. **Antes de crearla, sube el límite de gasto mensual** en AWS Settings (settings.aws.com/billing): con USD 20 el proyecto se pausa a las ~6 h de GPU.

## Requisitos (una vez)

1. Cuota "Running On-Demand G and VT instances" ≥ 4 vCPU en `us-east-2` (aprobada: 8 vCPU, alcanza para dos g6e.xlarge o una g6e.2xlarge).
2. AWS CLI con sesión: `aws login --profile alexis` (el script usa `AWS_PROFILE=alexis` y `AWS_REGION=us-east-2` por defecto). También corre tal cual en AWS CloudShell (us-east-2), sin perfil.
3. `jq`, `curl` y `openssl` instalados.

## Paso a paso

```bash
./infra/aws-gpu/gpu.sh crear     # rol IAM, firewall 80/443, IP fija, parámetros SSM, instancia
./infra/aws-gpu/gpu.sh prender   # espera hasta que /health responda 200 (1a vez ~10-15 min)
./infra/aws-gpu/gpu.sh estado
```

Prueba directa (sin pasar por el gateway):

```bash
eval "$(./infra/aws-gpu/gpu.sh gateway | sed 's/^/export /')"
curl -s "$UPSTREAM_LLM_BASE_URL/models" -H "Authorization: Bearer $UPSTREAM_LLM_API_KEY"
curl -s "$UPSTREAM_LLM_BASE_URL/chat/completions" -H "Authorization: Bearer $UPSTREAM_LLM_API_KEY" \
  -H "Content-Type: application/json" \
  -d "{\"model\":\"$UPSTREAM_MODEL_ID\",\"messages\":[{\"role\":\"user\",\"content\":\"Hola\"}],\"max_tokens\":32}"
```

## Conectar el gateway

```bash
./infra/aws-gpu/gpu.sh gateway   # imprime UPSTREAM_LLM_BASE_URL / API_KEY / MODEL_ID / TIMEOUT
```

Pega esas cuatro líneas en `.env.production` (o en las variables/secretos de GitHub que usa `deploy-api.yml`) y vuelve a desplegar como dice el README principal. El script de despliegue prueba `GET /models` antes de publicar, así que **prende la GPU antes de redeployar**. Para volver a Modal, restaura las variables anteriores y redeploya.

Mientras la instancia está apagada, el gateway responde error de proveedor: prende la GPU antes de una demo.

## Prender y apagar (cuidar créditos)

- `gpu.sh prender` / `gpu.sh apagar`. Apagada no cobra GPU. Los pesos van por defecto al NVMe local de la g6e (`MODEL_CACHE=nvme`): se borran al apagar y se vuelven a bajar de Hugging Face al prender. Medido el 8 dic 2026: bajar 35 GB ~4 min, cargar a GPU + compilar ~3 min, total ~7 min hasta responder; reiniciar vLLM con los pesos ya en NVMe ~3.5 min. Con `MODEL_CACHE=ebs` se guardan en el disco EBS, pero un gp3 base lee a 125 MB/s y justo después de agrandarlo bajó a ~11 MB/s (la carga iba a tardar 40 min).
- **Auto-apagado**: si vLLM genera menos de `MIN_TOKENS` tokens (500) en `IDLE_MINUTES` (10 por defecto) y no hay peticiones corriendo, la instancia se detiene sola. Cuenta tokens y no peticiones, para que un "ping" cada pocos minutos no la mantenga prendida. Se revisa cada minuto, con 10 min de gracia tras el arranque. Para cambiarlo sin tocar el modelo: `gpu.sh ajustar IDLE_MINUTES=20 MIN_TOKENS=500`. Instancia creada antes: `gpu.sh actualizar` instala el chequeo nuevo.
- Recomendado además: una alarma de AWS Budgets a USD 20/40/60.

## Arranque rápido (bajo demanda, ~2.3 min en vez de ~7.8)

Modelado como programa entero mixto en [`optimizacion/milp_arranque_frio.py`](optimizacion/milp_arranque_frio.py) (`pip install numpy scipy && python3 optimizacion/milp_arranque_frio.py`). De los ~465 s del arranque en frío, ~263 s eran bajar los 35 GB de Hugging Face. Tres cambios:

| Cambio | Ahorro estimado | Cómo |
|---|---|---|
| Pesos en S3 (misma región), leídos directo a la GPU con Run:ai Model Streamer | ~4 min | `gpu.sh s3-subir` una vez, con la instancia prendida (~USD 0.80/mes por 35 GB) |
| Capturar solo 7 CUDA graphs (1…64) en vez de ~50 (hasta 512) | ~1 min | ya en la config por defecto (`EXTRA_ARGS`); misma velocidad con 1-64 peticiones |
| Disco gp3 a 625 MB/s solo en la semana de evaluación | ~25 s | `gpu.sh disco 625` (~USD 0.70/día); después `gpu.sh disco 125` |

Instancia creada antes de este cambio: `gpu.sh actualizar` (sube el `start-vllm.sh` nuevo) y agrega la flag a su config: `gpu.sh modelo Qwen/Qwen3.6-35B-A3B-FP8 EXTRA_ARGS='--language-model-only --cudagraph-capture-sizes 1 2 4 8 16 32 64'` (esto borra `MODEL_S3_URI`: corre `s3-subir` después). Para comprobar el resultado: `gpu.sh apagar`, espera a que se detenga y `gpu.sh medir` (imprime cada fase y los tiempos internos de vLLM).

Auto-apagado: `IDLE_MINUTES=10` también durante el jurado. El jurado no espera el arranque: con la GPU apagada lo contesta el segundo modelo (ver `PRIORITY_CAMPAIGNS` en `env.example`).

### El gateway la prende solo

Con `GPU_INSTANCE_ID` configurado, el gateway sondea `/v1/models` (3 s) si vLLM no ha respondido en el último minuto. Si no contesta, manda `StartInstances` (a lo más una vez cada 30 s) y responde `503 gpu_warming_up` al instante, sin cobrar. Abrir el chat (`POST /v1/warmup`) también la prende. El auto-apagado la vuelve a detener.

Credenciales para Lightsail (no tiene rol IAM): un usuario IAM con solo esta política, y sus llaves en `GPU_AWS_ACCESS_KEY_ID` (variable) y `GPU_AWS_SECRET_ACCESS_KEY` (secreto) de GitHub, más `GPU_INSTANCE_ID` y `GPU_AWS_REGION`:

```json
{"Version":"2012-10-17","Statement":[
 {"Effect":"Allow","Action":"ec2:StartInstances",
  "Resource":"arn:aws:ec2:us-east-2:<cuenta>:instance/<id-de-la-instancia>"},
 {"Effect":"Allow","Action":"ec2:DescribeInstances","Resource":"*",
  "Condition":{"StringEquals":{"aws:RequestedRegion":"us-east-2"}}}]}
```

`ec2:DescribeInstances` es para la píldora de estado del chat (`GET /v1/gpu/status`: apagada, encendiéndose, cargando, lista o atorada). AWS no deja limitarlo a una instancia, por eso va con `"*"` y solo la región. Sin ese permiso el chat sigue funcionando, pero la píldora no puede decir si la GPU está apagada ("No pudimos leer el estado de la GPU"). Cambiar la política no requiere redesplegar: las mismas llaves la toman al momento.

## Poner o cambiar modelos

Un modelo por GPU. Cambiar = actualizar la config en SSM y reiniciar vLLM (descarga los pesos de Hugging Face la primera vez):

```bash
./infra/aws-gpu/gpu.sh modelo Qwen/Qwen3.6-35B-A3B-FP8                 # el de producción
./infra/aws-gpu/gpu.sh modelo Qwen/Qwen3-8B MAX_MODEL_LEN=32768 EXTRA_ARGS= # uno chico y rápido
./infra/aws-gpu/gpu.sh modelo openai/gpt-oss-20b TOOL_CALL_PARSER=openai REASONING_PARSER=openai_gptoss \
    DEFAULT_CHAT_TEMPLATE_KWARGS= EXTRA_ARGS=
./infra/aws-gpu/gpu.sh logs 100    # ver descarga/arranque
./infra/aws-gpu/gpu.sh config      # ver la config activa
```

Variables que acepta `modelo` (todas opcionales): `MAX_MODEL_LEN`, `MAX_NUM_SEQS`, `GPU_MEMORY_UTILIZATION`, `TOOL_CALL_PARSER`, `REASONING_PARSER`, `DEFAULT_CHAT_TEMPLATE_KWARGS`, `EXTRA_ARGS`, `VLLM_IMAGE`, `IDLE_MINUTES`, `LIMIT_MM_PER_PROMPT`. Para modelos con acceso restringido en Hugging Face: `aws ssm put-parameter --name /refillmx/refillmx-gpu/hf-token --type SecureString --value hf_xxx`.

### Visión e identidad del modelo (instancias ya creadas)

La config por defecto de instancias nuevas ya no trae `--language-model-only`: el encoder de visión carga y `--limit-mm-per-prompt '{"image":4}'` permite adjuntar imágenes (`image_url` en Chat Completions, `input_image` en Responses, bloques `image` en Messages). El precio es ~80 s más de arranque en frío. **Una instancia creada antes conserva su config en SSM** hasta que la actualices:

```bash
./infra/aws-gpu/gpu.sh actualizar   # start-vllm.sh nuevo (acepta LIMIT_MM_PER_PROMPT)
./infra/aws-gpu/gpu.sh modelo Qwen/Qwen3.6-35B-A3B-FP8 \
  EXTRA_ARGS='--cudagraph-capture-sizes 1 2 4 8 16 32 64' \
  LIMIT_MM_PER_PROMPT='{"image":4}'
./infra/aws-gpu/gpu.sh logs 100     # confirma que vLLM arrancó con el encoder de visión
```

Esto borra `MODEL_S3_URI` (corre `s3-subir` después si lo usabas). En el gateway, `gpu.sh gateway` ahora también imprime `INFERENCE_PROVIDER`, `GPU_MODEL`, `GPU_AWS_REGION` y `UPSTREAM_VISION_ENABLED=1`: pégalas en `.env.production` y redeploya para que el system prompt de identidad que inyecta el gateway (`domain/identity.ts`) diga la verdad. Si el checkpoint desplegado resultara ser solo-texto, vLLM no arrancará con visión: revierte quitando `LIMIT_MM_PER_PROMPT` y pon `UPSTREAM_VISION_ENABLED=0`.

Después de cambiar de modelo, actualiza `UPSTREAM_MODEL_ID` en el gateway y redeploya (el nombre público `qwen3.6-35b-a3b` y su precio viven en `apps/api/src/domain/catalog.ts`).

**¿Qué cabe en una L40S (48 GB)?** Modelos hasta ~35B en FP8 o ~70B en 4 bits (AWQ/GPTQ) con contexto corto. Qwen3.6-35B-A3B FP8 usa ~36 GB de pesos y deja lugar a 16k de contexto con 64 secuencias.

**Dos modelos a la vez** (p. ej. el gateway ya soporta `UPSTREAM_SECONDARY_MODEL_ID`): la cuota de 8 vCPU permite una segunda instancia: `GPU_NAME=refillmx-gpu-2 ./infra/aws-gpu/gpu.sh crear` y luego `GPU_NAME=refillmx-gpu-2 ./infra/aws-gpu/gpu.sh modelo …`. El gateway hoy usa una sola `UPSTREAM_LLM_BASE_URL`, así que ambos modelos tendrían que estar detrás del mismo host (pendiente si se necesita).

**Más grande**: `GPU_INSTANCE_TYPE=g6e.2xlarge` (misma GPU, más CPU/RAM) o p5 con H100 (otra cuota, ~USD 6.9/h) para gpt-oss-120b.

## Prueba del 8 dic 2026

- `crear` en CloudShell (us-east-2): `InsufficientInstanceCapacity` en las 3 zonas al primer intento; salió al reintentar ~1 min después.
- `/v1/models` sin llave → 401; `/metrics` → 404; certificado de Let's Encrypt para `<ip>.sslip.io` sin intervención.
- Chat de 35 → 186 tokens (código Python correcto) en 1.5 s: ~120 tokens/s con una sola petición, sin razonamiento (`reasoning_tokens: 0`).
- Llamada a herramienta: con `qwen3_coder` sale en `tool_calls` con `finish_reason: tool_calls`.

## Seguridad y privacidad

- Solo 80/443 abiertos; sin SSH (entra con `aws ssm start-session --target <id>`). vLLM escucha solo en localhost; Caddy expone `/v1/*` y `/health`, no `/metrics`.
- Todas las rutas `/v1/*` exigen `Authorization: Bearer <api-key>`. La llave vive en SSM como SecureString; la instancia solo puede leer `/refillmx/<nombre>/*`.
- vLLM v0.34 no registra el contenido de las peticiones por defecto y Caddy descarta el log de acceso. Si cambias el upstream de producción a esta instancia, revisa el texto de la página de privacidad, que hoy menciona el servidor del modelo en Modal.
- Quien pueda escribir `/refillmx/<nombre>/config` controla lo que corre la instancia: no des acceso a SSM a nadie más.

## Problemas comunes

- `InsufficientInstanceCapacity`: `crear` ya prueba todas las zonas de la región; si ninguna tiene L40S libre, reintenta en unos minutos (o fija una zona con `GPU_SUBNET_ID=subnet-…`).
- `VcpuLimitExceeded`: la cuota no aplica aún o ya hay otra instancia G encendida.
- Certificado HTTPS: Caddy lo pide a Let's Encrypt al arrancar; si `prender` se queda en HTTP 000 más de 15 min, revisa `aws ssm start-session` → `journalctl -u refillmx-caddy`.
- Bootstrap: `/var/log/refillmx-bootstrap.log` en la instancia.
