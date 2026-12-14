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