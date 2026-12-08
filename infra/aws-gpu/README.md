# RefillMX · GPU propia en AWS (EC2 + vLLM)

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
- **Auto-apagado**: si vLLM no recibe peticiones en `IDLE_MINUTES` (30 por defecto), la instancia se detiene sola. Para una demo larga: `gpu.sh modelo <modelo-actual> IDLE_MINUTES=0` y luego regrésalo a 30.
- Recomendado además: una alarma de AWS Budgets a USD 20/40/60.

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

Variables que acepta `modelo` (todas opcionales): `MAX_MODEL_LEN`, `MAX_NUM_SEQS`, `GPU_MEMORY_UTILIZATION`, `TOOL_CALL_PARSER`, `REASONING_PARSER`, `DEFAULT_CHAT_TEMPLATE_KWARGS`, `EXTRA_ARGS`, `VLLM_IMAGE`, `IDLE_MINUTES`. Para modelos con acceso restringido en Hugging Face: `aws ssm put-parameter --name /refillmx/refillmx-gpu/hf-token --type SecureString --value hf_xxx`.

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
