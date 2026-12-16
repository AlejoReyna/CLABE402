# Guardia y jurado — Clabe402 Sentinel

El bot **Clabe402 Sentinel** (`apps/sentinel/`) corre en el servidor Lightsail (fuera del contenedor GPU) y monitorea en solo lectura:

- Cloud Run `clabe402-mini` (GCP `us-central1`)
- Gateway `https://www.clabe402.xyz`
- Costos estimados y incidentes persistentes

Los scripts de guardia del monorepo **no encienden GPUs** ni llaman a `POST /v1/warmup`.

## Scripts

| Script | Rol |
|--------|-----|
| `scripts/guardia.mjs` | Sondeo ligero de `/health` y `/v1/gpu/status`; log JSONL en `data/guardia.log.jsonl`. |
| `scripts/ventana-mini.mjs` | Persiste la ventana protegida en `data/ventana-mini.json` y emite variables `VENTANA_*` para Sentinel. |
| `scripts/guardia.test.mjs` | Prueba local con servidor HTTP mock. |

## Perfil JURADO

En Telegram: `/jurado`. Sentinel aumenta la frecuencia de sondeo del gateway y alerta si:

- El gateway no responde
- En ventana protegida, el mínimo de instancias es menor al configurado
- La instancia está apagada cuando se esperaba `min ≥ 1`

**No** se inicia AWS ni se usan vouchers para generar tráfico de prueba.

## Operación con evaluación

1. Antes del jurado: `node scripts/ventana-mini.mjs --inicio … --fin … --min 1`
2. Copiar las líneas `VENTANA_*` al `.env` de Sentinel en Lightsail.
3. `/jurado` en el bot cuando empiece la ventana.
4. Cron opcional en Lightsail: `GUARDIA_PROFILE=jurado node scripts/guardia.mjs --strict` cada minuto (alertas por exit code a tu sistema).

Despliegue completo del bot: [apps/sentinel/README.md](../apps/sentinel/README.md).
## Estado de la GPU en la auditoría del jurado

La pestaña **Estado** de `/auditoria/` (`GET /v1/audit/status`) muestra la GPU que usa producción: la de Google
Cloud Run (`clabe402-mini`, el modelo de `UPSTREAM_EXTRA_MODELS`, de preferencia el de `CHAT_DEFAULT_MODEL`). Solo
si ningún modelo corre en Cloud Run muestra la EC2. Nunca llama a la URL del servicio, así que no la enciende.

- Lee el servicio con la API de Cloud Run v2 y las instancias con Cloud Monitoring
  (`run.googleapis.com/container/instance_count`), con una cuenta de servicio de solo lectura
  (`roles/run.viewer` y `roles/monitoring.viewer`) en el secreto `GCP_SERVICE_ACCOUNT_JSON`.
- Si la organización prohíbe llaves (`constraints/iam.disableServiceAccountKeyCreation`), usa federación de
  identidades con AWS: la variable `GCP_WIF_CONFIG` guarda el JSON de
  `gcloud iam workload-identity-pools create-cred-config ... --aws` (no tiene secretos) y el gateway firma con sus
  propias llaves `GPU_AWS_ACCESS_KEY_ID` / `GPU_AWS_SECRET_ACCESS_KEY`. Google cambia esa firma por un token de la
  misma cuenta de solo lectura. Si hay llave, se usa la llave; un secreto vacío se ignora.
- El servicio se deduce de la URL `https://SERVICIO-NUMERO.REGION.run.app`; si la URL es de las antiguas,
  define `GPU_CLOUD_RUN_SERVICE=projects/<proyecto>/locations/us-central1/services/clabe402-mini`.
- Sin la llave, la tarjeta solo sabe si el modelo contestó en los últimos 15 min a través del gateway (`ready`);
  si no, dice `unknown` y «sin acceso de lectura a Google Cloud».
