# GCP: dual Clabe402 Mini + Nano en media RTX PRO 6000

Documento de referencia tras la prueba exitosa (dic 2026). **Producción** sigue con una sola instancia Gemma; esta configuración está **lista para activación**, no desplegada en el gateway público.

## Objetivo comercial

| Tier | Id catálogo (propuesto) | Upstream | Uso |
|------|-------------------------|----------|-----|
| Clabe402 Mini | `gemma-4-26b` | `nvidia/Gemma-4-26B-A4B-NVFP4` | Programación, agentes, tareas complejas |
| Clabe402 Nano | `qwen3-1.7b` | `Qwen/Qwen3-1.7B` (o id HF exacto del despliegue) | Autocompletado, consultas rápidas |

Misma facturación base de GPU (una media RTX en Cloud Run).

## Parámetros vLLM probados

| | Gemma 4 26B | Qwen3 1.7B |
|---|-------------|------------|
| VRAM presupuestada | 32,40 GiB | 10,01 GiB |
| `--max-model-len` | 65536 | 16384 |
| `--max-num-seqs` | 8 | 4 |
| `--gpu-memory-utilization` | 0.68 | 0.21 |

Margen VRAM libre ~11 %. Arranque conjunto ~11 min 41 s.

## Validación funcional

| Prueba | Gemma | Qwen |
|--------|-------|------|
| Carga | ✅ | ✅ |
| Inferencia simultánea | ✅ | ✅ |
| Streaming | ✅ | ✅ |
| Tokens / billing | ✅ | ✅ |
| Tool calls | ✅ | ✅ |
| Auth | ✅ | ✅ |

**Riesgo abierto:** latencia variable en Qwen antes de uso intensivo con agentes.

## Archivos en el repo

- `infra/gcp-gpu/dual.py` — constantes y JSON de despliegue/documentación.
- `infra/gcp-gpu/dual-test.sh` — smoke HTTP a dos bases `/health` (no despliega).
- `scripts/dual-check.mjs` — comprueba que el gateway lista Mini (y Nano si `DUAL_CHECK_NANO=1`).

## Activación en gateway (cuando proceda)

1. Desplegar revisión dual o dos URLs en `UPSTREAM_EXTRA_MODELS` según arquitectura elegida.
2. Añadir `qwen3-1.7b` al catálogo con tarifas MXN.
3. `CHAT_VISIBLE_MODELS=gemma-4-26b,qwen3-1.7b` (orden comercial).
4. Sentinel: `GCP_DEPLOYMENT_MODE=dual`, `GATEWAY_NANO_MODEL_ID=qwen3-1.7b`.
5. Prueba de estrés y monitor en perfil GRABACIÓN/JURADO.

## Presupuesto

La prueba consumió GPU temporalmente; no quedó segunda instancia permanente ni tráfico Nano en producción.