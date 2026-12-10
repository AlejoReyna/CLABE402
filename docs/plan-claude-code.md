# Claude Code con Clabe402

Estado: implementado y probado en local (gateway de prueba + Claude Code 2.1.337). Falta la prueba en producción con la GPU real.

Meta: igual que con Codex. Se te acaba el uso de Claude, corres un comando sin salir de Claude Code, pagas con CoDi, la GPU se prende y retomas la misma conversación con el modelo abierto de Clabe402.

## Flujo

1. **Recargar dentro de Claude Code.** Escribe `!clabe402 recargar` (o `!clabe402 recargar --push`). El modo `!` corre el comando en tu máquina: manda el push CoDi o abre el QR como imagen, espera `CHARGE_PAID` y el webhook prende la GPU. **Todavía no se prueba el `!` dentro de Claude Code** con un pago real; si se traba, corre el mismo comando en otra terminal.
2. **Retomar.** Sal de Claude Code (`/exit`) y corre `clabe402 seguir --claude`. Espera a que la GPU esté lista y abre `claude --resume <sesión> "<mensaje>"` con estas variables (sólo para ese proceso, no toca tu configuración):

   | Variable | Valor |
   | --- | --- |
   | `ANTHROPIC_BASE_URL` | URL del gateway |
   | `ANTHROPIC_AUTH_TOKEN` | tu llave `sk-refill-…` (se quita `ANTHROPIC_API_KEY`) |
   | `ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_OPUS/SONNET/HAIKU_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL` | el modelo de Clabe402 |
   | `CLAUDE_CODE_MAX_CONTEXT_TOKENS` | la ventana (`login --ventana`, por defecto 16384) |
   | `CLAUDE_CODE_MAX_OUTPUT_TOKENS` | 4096 (con 32000 Claude Code compacta sin parar en 16k) |

   También pasa `--tools Bash,Read,Edit,Write,Glob,Grep` para que quepa en la ventana (ver tabla abajo).
3. **Si la conversación no cabe**, `seguir --claude` abre una sesión nueva con un resumen sacado de `~/.claude/projects/<carpeta>/<sesión>.jsonl` (pedidos, últimos comandos, último mensaje). Opciones: `--resume` fuerza retomar, `--resumen` fuerza el resumen, `--nuevo` empieza limpio, `--mensaje "…"` cambia lo que se le pide.

## Medido con Claude Code real

| Primer pedido | Caracteres | Tokens aprox. |
| --- | --- | --- |
| Herramientas por defecto (15) | ~56k (38k son esquemas de herramientas) | ~15k |
| `--tools Bash,Read,Edit,Write,Glob,Grep` | ~20k | ~5.5k |

Con 15 herramientas no cabe en los 16k de la g6e; con 6 sí, y queda espacio para la conversación. `seguir --claude --resume` funcionó con ventanas de 16384 y 32768.

## `/v1/messages` en el gateway

`apps/api/src/domain/messages.ts` traduce Anthropic Messages a chat completions para vLLM, y `ChatService.runMessages` responde en formato Anthropic. Usa el mismo cobro, reserva y eventos que `/v1/chat/completions`.

- `system`, texto, `tool_use` y `tool_result` pasan a mensajes de chat, `tool_calls` y mensajes `tool`. Los bloques `thinking` se tiran. Imágenes y documentos pasan como texto de aviso.
- Se ignoran `thinking`, `cache_control`, `context_management`, `output_config`, `metadata` y campos beta. Las herramientas de servidor (sin `input_schema`) se saltan.
- `max_tokens` se acota al límite del gateway (máximo 4096).
- Un modelo que no existe (por ejemplo `claude-haiku-4-5`) se manda al primer modelo de Clabe402.
- Streaming SSE de Anthropic: `message_start`, `content_block_*`, `message_delta`, `message_stop`. Los argumentos de herramientas se juntan y salen en un solo `input_json_delta`.
- Errores en formato Anthropic: 402 → `billing_error` con el comando para recargar; GPU arrancando → 529 `overloaded_error` con `retry-after: 20`, así Claude Code reintenta.
- `POST /v1/messages/count_tokens` estima por caracteres.
- Autenticación sólo con `Authorization: Bearer` (lo que manda `ANTHROPIC_AUTH_TOKEN`).

Pruebas: `apps/api/tests/messages.test.ts` y `apps/cli/tests/codex.test.ts`.

## Riesgos

- Qwen3.6 es más chico que Claude y sigue peor las instrucciones de herramientas de Claude Code. Para la demo, una tarea corta y concreta.
- 16k es justo. Si hace falta más, subir `MAX_MODEL_LEN` en la GPU (cambio de infraestructura, con OK de Alexis) y `clabe402 login --ventana 32768`.
- Claude Code cambia seguido; el traductor ignora campos desconocidos en vez de rechazarlos.
