# AGENTS.md — Guía para agentes en Clabe402

Lee también [therealmasterprompt.md](therealmasterprompt.md) (Fase 1, matriz V-01–V-14, Fase 2 bloqueada hasta críticos en verde).

## Producto e inferencia (estado dic 2026)

- **Gateway público:** `https://www.clabe402.xyz` (Lightsail; no alterar comportamiento productivo desde bots de monitoreo).
- **GPU Mini productiva (GCP):** Cloud Run `clabe402-mini`, región `us-central1`, **media** NVIDIA RTX PRO 6000 Blackwell (0,5 GPU, ~48 GiB VRAM), motor **vLLM**, modelo upstream `nvidia/Gemma-4-26B-A4B-NVFP4`.
- **Tráfico actual:** una revisión con **Gemma 4 26B** (marca **Clabe402 Mini** / id catálogo `gemma-4-26b`) atiende el **100 %** del tráfico público. **No** hay segunda instancia permanente ni Qwen publicado en el gateway hasta activación explícita.

## Dual Mini + Nano (probado, no publicado)

En revisión **aislada** se validó correr **dos** modelos vLLM en la **misma** media RTX PRO 6000:

| Marca comercial | Modelo real | VRAM presup. | Contexto | max seqs | GPU util |
|-----------------|-------------|--------------|----------|----------|----------|
| **Clabe402 Mini** (`gemma-4-26b`) | Gemma 4 26B | 32,40 GiB | 65 536 | 8 | 68 % |
| **Clabe402 Nano** (`qwen3-1.7b`) | Qwen3 1.7B | 10,01 GiB | 16 384 | 4 | 21 % |

~**11 %** VRAM sin asignar (margen). Arranque conjunto ~**11 min 41 s**. Carga, inferencia simultánea, streaming, tokens, tools y auth: OK en ambos. **Qwen:** variabilidad de latencia — investigar antes de promover para agentes.

**Herramientas:** `infra/gcp-gpu/dual.py`, `dual-test.sh`, `dual-check.mjs`. Tras la prueba se retiró acceso a la revisión dual; producción siguió solo Gemma.

**Recomendación operativa:** activar ambos en catálogo cuando el negocio lo decida → prueba de estrés (p. ej. Grok Build) → campaña. Dos tiers comerciales, **mismo costo base de GPU** (una media RTX).

## Qué no hacer

- No encender/apagar/redesplegar GCP/AWS desde Telegram/Sentinel v1.
- No generar inferencias de pago desde el monitor (solo `/prueba` con `SENTINEL_ALLOW_PROBE=1` y clave dedicada).
- No asumir que la revisión Cloud Run «Ready» implica modelo cargado ni GPU lista (ver Sentinel / guardia).
- No publicar Qwen/Nano en el gateway sin alinear `UPSTREAM_EXTRA_MODELS`, precios y `CHAT_VISIBLE_MODELS`.

## Monitoreo

- **Clabe402 Sentinel:** `apps/sentinel/` — Telegram, solo lectura GCP + gateway; perfiles NORMAL / GRABACIÓN / JURADO.
- **Guardia:** `scripts/guardia.mjs`, `ventana-mini.mjs`, `docs/guardia-jurado.md`.

## Referencias rápidas

| Tema | Ruta |
|------|------|
| Despliegue GPU GCP (single) | [infra/gcp-gpu/gpu-gcp.sh](infra/gcp-gpu/gpu-gcp.sh) |
| Dual Mini+Nano (experimental) | [docs/infra-gcp-dual-mini-nano.md](docs/infra-gcp-dual-mini-nano.md) |
| AWS / Modal | [infra/aws-gpu/README.md](infra/aws-gpu/README.md), [infra/modal/README.md](infra/modal/README.md) |
| Catálogo y extras | `apps/api/src/domain/catalog.ts`, `UPSTREAM_EXTRA_MODELS` en [env.example](env.example) |
| Tope de personas activas en la GPU y prueba de carga | [docs/tope-usuarios-gpu.md](docs/tope-usuarios-gpu.md), `scripts/prueba-carga-gpu.mjs` |
| Matriz de validación | [therealmasterprompt.md](therealmasterprompt.md) §7 |