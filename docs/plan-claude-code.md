# Plan: recargar desde Claude Code y seguir con Clabe402

Estado: plan, sin código. La versión de Codex está en este mismo PR (`apps/cli`, `docs/conectar-codex.md`).

Meta: igual que con Codex. Se te acaba el uso de Claude, corres un comando sin salir de Claude Code, pagas con CoDi, la GPU se prende y retomas la misma conversación con el modelo abierto de Clabe402.

## Flujo

1. **Recargar dentro de Claude Code.** Escribes `!clabe402 recargar`. El modo `!` de Claude Code corre un comando local. Como `clabe402` es un comando de terminal, en principio corre igual que en Codex (push CoDi o QR como imagen, espera `CHARGE_PAID` y el webhook prende la GPU), pero **no se ha probado dentro de Claude Code**: falta confirmar que el `!` aguanta la espera del pago y que la imagen del QR se abre.
2. **Retomar.** Sales de Claude Code y corres `clabe402 seguir --claude`. El comando espera a que la GPU esté lista y luego abre `claude --continue` con estas variables:
   - `ANTHROPIC_BASE_URL=<gateway>`
   - `ANTHROPIC_AUTH_TOKEN=<llave sk-refill>`
   - `ANTHROPIC_MODEL=qwen3.6-35b-a3b`
   - `ANTHROPIC_DEFAULT_HAIKU_MODEL=qwen3.6-35b-a3b`

   `--continue` reabre la conversación más reciente de esta carpeta, que vive en `~/.claude/projects/`. Igual que Codex, Claude Code no cambia de proveedor a media sesión; por eso se reabre.
3. **Si la conversación no cabe en la ventana de la GPU**, `seguir --claude` abre una sesión nueva con un resumen. Lo saca de la transcripción JSONL de `~/.claude/projects/<carpeta>/<sesión>.jsonl`: pedidos, últimos comandos y último mensaje. Es lo mismo que ya hace `seguir` con Codex.

## Lo que falta en el gateway: `/v1/messages`

Claude Code sólo habla el formato Anthropic Messages cuando se usa `ANTHROPIC_BASE_URL` ([guía de compatibilidad de gateways](https://code.claude.com/docs/en/llm-gateway-protocol.md)). Hoy el gateway sólo tiene `/v1/chat/completions` y `/v1/responses` (en `docs/conectar-apps.md`, Claude Code aparece como "fase 3"). El nuevo endpoint traduce Messages a chat completions para vLLM y de vuelta, reusando el cobro, la reserva y los eventos de `/v1/responses`:

| Pieza | Detalle |
| --- | --- |
| `POST /v1/messages` | `system` y `messages` pasan a mensajes de chat; bloques `text`, `tool_use` y `tool_result` pasan a `tool_calls` y mensajes `tool`; `tools[].input_schema` pasa a `function.parameters`; `max_tokens` se acota al límite del gateway |
| Streaming | SSE de Anthropic: `message_start`, `content_block_start/delta/stop` (`text_delta`, `input_json_delta`), `message_delta` con `stop_reason` y `usage`, `message_stop`. Nada de buffer: Claude Code se traba si la respuesta llega entera al final |
| Campos que no aplican | Ignorar `thinking`, `cache_control`, `context_management`, `output_config`, `metadata`, campos beta de herramientas (`strict`, `defer_loading`) y la cabecera `anthropic-beta`. Quitar los bloques `thinking` y `redacted_thinking` de turnos viejos (vienen firmados por Anthropic). Aceptar `role: "system"` dentro de `messages` |
| `POST /v1/messages/count_tokens` | Opcional. Sin él, Claude Code estima por caracteres |
| Errores | Formato de error de Anthropic (`{"type":"error","error":{"type","message"}}`). 402 con el enlace de pago en el mensaje, 529/503 mientras arranca la GPU, `retry-after` en segundos |
| Autenticación | `Authorization: Bearer` (lo que manda `ANTHROPIC_AUTH_TOKEN`) y también `x-api-key` |
| `HEAD /api/hello` | Responder 200 o 404; es un sondeo al arrancar |

## El límite real: la ventana de contexto

Claude Code manda en cada pedido un system prompt y definiciones de herramientas bastante más grandes que Codex. Codex ya usa unos 8k tokens propios, medido con Codex 0.175 contra el gateway local. La g6e sirve con `--max-model-len 16384` (`infra/aws-gpu/user-data.sh`). Con 16k, Claude Code casi seguro no cabe ni en una sesión nueva.

- **Necesario:** subir `MAX_MODEL_LEN` a 32k o más en la GPU, y medir antes si la L40S de 48 GB aguanta el caché KV de Qwen3.6-35B-A3B en FP8. Es un cambio de infraestructura y necesita el OK de Alexis.
- Declarar la ventana real a Claude Code (por defecto asume 1M; ver [model-config](https://code.claude.com/docs/en/model-config.md)), para que compacte antes de pasarse.
- Medir con Claude Code real cuántos tokens manda en el primer pedido, igual que se hizo con Codex.

## Orden y esfuerzo

1. **Medir (1 h).** Correr Claude Code contra un `/v1/messages` de juguete y registrar el tamaño del primer pedido. Esto decide la ventana necesaria.
2. **`/v1/messages` con streaming y herramientas (1 día),** con pruebas: texto, herramienta y respuesta de herramienta, streaming, 402, GPU arrancando.
3. **Subir la ventana de la GPU (2 h + arranque),** con OK de Alexis.
4. **`clabe402 seguir --claude` (2 h):** variables, `claude --continue` y resumen desde `~/.claude/projects`.
5. **Prueba real con un centavo,** igual que con Codex.

## Riesgos

- Qwen3.6 es un modelo más chico que Claude: seguirá las instrucciones de herramientas de Claude Code peor que Claude. Para la demo conviene una tarea corta y concreta.
- Si la ventana no se puede subir lo suficiente, la salida es una sesión nueva con resumen, menos herramientas activas (menos MCP) o un modelo con más contexto.
- Claude Code cambia seguido: la traducción debe ignorar campos desconocidos en lugar de rechazarlos.
