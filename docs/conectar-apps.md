# Conectar apps de código a Clabe402

Kubo tiene una pestaña **Conectar**: eliges tu app y Kubo copia la configuración lista (URL del gateway + tu llave)
o, en el companion de escritorio, la escribe por ti con dos clics. También hay un instalador de una línea:

```sh
curl -fsSL https://TU-GATEWAY/install.sh | sh -s -- https://TU-GATEWAY
```

El script pide la llave sin mostrarla (o la toma de `REFILLMX_API_KEY`), detecta Kimi Code, opencode y Continue,
pregunta antes de tocar cada uno y guarda tu original como `*.refillmx-backup`. Se sirve como `text/plain` para
que puedas leerlo antes: `curl -fsSL https://TU-GATEWAY/install.sh | less`.

## Qué clientes funcionan

El gateway solo habla **OpenAI Chat Completions** (`/v1/chat/completions`). Contexto del modelo: 16 384 tokens
(`VLLM_MAX_MODEL_LEN`); salida máxima: la que anuncia `GET /v1/models` en `max_output_tokens` (hasta 16,384 según el modelo).

| App | Cómo se conecta | Estado |
| --- | --- | --- |
| Kimi Code CLI 2.9 (`@moonshot-ai/kimi-code`) | `~/.kimi-code/config.toml`, proveedor `type = "openai"` | **Probado de verdad** contra el gateway local: chat, 23 herramientas, 402. Kubo y el instalador lo escriben. |
| opencode 1.19 | `~/.config/opencode/opencode.json` con `@ai-sdk/openai-compatible`; la llave va en `~/.config/refillmx/api-key` (`{file:…}`) | **Probado de verdad.** Kubo y el instalador lo escriben. |
| Continue (CLI `cn` 1.5; misma `config.yaml` que la extensión) | `~/.continue/config.yaml` + `${{ secrets.REFILLMX_API_KEY }}` en `~/.continue/.env` | **Probado de verdad** con `cn`. La extensión de VS Code/JetBrains solo por documentación. Si ya tienes `config.yaml`, Kubo no lo reescribe y te da el modelo para pegar. |
| Zed | `language_models.openai_compatible.refillmx` en settings.json; llave en la UI o `REFILLMX_API_KEY` | Solo documentación. |
| Cline | API Provider «OpenAI Compatible» en su panel | Solo documentación. Pon Max Output Tokens ≤ el tope del catálogo. |
| Cursor | «Override OpenAI Base URL» + OpenAI API Key | Solo documentación. El override es global para modelos OpenAI. |
| Codex CLI | Solo `wire_api = "responses"` | No funciona todavía (fase 3). |
| Claude Code | `/v1/messages` (Anthropic) | Funciona en local con `clabe402 seguir --claude` (6 herramientas, ventana 16k). Guía: [plan-claude-code.md](plan-claude-code.md). |

Fuentes vigentes (6 dic 2026): [Kimi Code: proveedores](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/providers-and-models.html),
[Kimi Code: archivos](https://www.kimi.com/code/docs/en/kimi-code-cli/configuration/config-files),
[opencode: proveedores](https://opencode.ai/docs/en/providers/),
[Continue: OpenAI](https://docs.continue.dev/customize/model-providers/top-level/openai),
[Zed: API compatible](https://zed.dev/docs/ai/use-api-access.html),
[Cline: OpenAI Compatible](https://docs.cline.bot/provider-config/openai-compatible),
[Cursor: base URL propia](https://forum.cursor.com/t/how-to-use-a-custom-openai-compatible-api-in-cursor-setup-limits-and-tips/171497).

Nota: `kimi-cli` (Python, `~/.kimi`, tipo `openai_legacy`) ya no recibe mantenimiento; Kimi Code migra
`openai_legacy` → `openai` por su cuenta.

## Arreglos al gateway que salieron de las pruebas

1. Kimi Code manda `prompt_cache_key` en cada petición y el esquema estricto respondía 400. Ahora se acepta y no se
   reenvía a vLLM.
2. opencode manda `max_tokens: 32000` por defecto y el gateway rechaza más de `MAX_COMPLETION_TOKENS`. Las
   configuraciones fijan el límite y `GET /v1/models` ahora anuncia `max_output_tokens`. Alternativa no aplicada:
   recortar `max_tokens` al tope en vez de responder 400 (más plug and play para Cursor/Cline, pero cambia una
   garantía que hoy prueban los tests).

## Seguridad

- La vista previa en Kubo enmascara la llave; solo el portapapeles y los archivos de config la llevan.
- El webview nunca elige rutas: pide uno de 5 destinos fijos y Rust resuelve la ruta bajo tu carpeta de usuario.
  Rechaza enlaces simbólicos, escribe por archivo temporal + renombrado y deja los archivos con llave en modo 600.
- Escribir pide confirmación (dos clics) y dice qué archivo cambia.
- El instalador no pone la llave en la URL, en argumentos ni en la salida; no usa sudo ni instala programas.

## Pruebas

```sh
pnpm --filter api exec tsx --test ../ui/tests/connect-config.test.ts      # fusiones de config
TEST_DATABASE_URL=… TEST_BROWSER=… pnpm --filter api exec tsx --test tests/connect-browser.test.ts tests/coding-clients.test.ts
rustc --edition 2021 --test apps/desktop/src-tauri/src/client_config.rs -o /tmp/cc && /tmp/cc
shellcheck -s sh apps/ui/public/install.sh
```
