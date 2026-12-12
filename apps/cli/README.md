# clabe402

Abre Codex, Claude Code, OpenCode o Grok Build con tu saldo de Clabe402 en pesos mexicanos. Sin editar JSON, TOML ni variables de entorno.

```sh
npx clabe402            # menú: elige la app con las flechas y Enter
npx clabe402 codex      # directo a una app: codex, claude, opencode o grok
```

O instálalo una vez:

```sh
npm i -g clabe402
clabe402 claude
```

Necesitas Node.js 22 o más nuevo y la app que quieras abrir. Si no la tienes, `clabe402` te muestra cómo instalarla desde su sitio oficial; nunca instala programas por ti.

## La primera vez

`clabe402` te pregunta cómo quieres acceder:

- **Vincular con mi cuenta de Clabe402:** abre `/vincular` en tu navegador con un código `XXXX-XXXX`. Revisas que coincida y eliges Aprobar. La terminal recibe su propia llave para tu misma cuenta y saldo; tu llave del navegador no sale de ahí.
- **Canjear un voucher** o **Usar mi API key:** se escriben sin mostrarse en pantalla y nunca van como argumento.
- **Recargar con CoDi:** crea tu acceso con un cobro CoDi que tú apruebas en tu banco.

Las siguientes veces reutiliza tu sesión. `clabe402 logout` la cierra, y si vino de una vinculación revoca esa llave en el servidor.

## Comandos

| Comando | Qué hace |
| --- | --- |
| `clabe402` | Menú de apps, saldo, recargas y configuración |
| `clabe402 codex\|claude\|opencode\|grok [--modelo ID] [--sin-esperar] [-- ARGS]` | Revisa saldo y modelo, configura la app y la abre. Lo que va después de `--` llega tal cual a la app |
| `clabe402 login [--vincular\|--voucher\|--llave]` | Inicia sesión |
| `clabe402 logout` | Cierra la sesión en esta computadora |
| `clabe402 saldo` | Tu saldo |
| `clabe402 recargar [10\|20\|50] [--push TEL\|--qr]` | Cobro CoDi que apruebas tú; espera el pago |
| `clabe402 modelos [--usar ID]` | Modelos del servidor y cuál usar por defecto |
| `clabe402 gpu` | Espera a que la GPU esté lista (la puede encender si tienes saldo) |
| `clabe402 seguir [--claude]` | Retoma tu última sesión de Codex o Claude Code de esta carpeta |
| `clabe402 doctor` | Revisa servidor, sesión, modelos y apps. Solo lee: no enciende la GPU ni cobra |
| `clabe402 codex-setup` | Solo escribe el perfil de Codex |

Si no hay saldo, `clabe402` ofrece recargar antes de abrir la app. Nada se cobra sin que lo elijas.

## Qué toca en tu computadora

| App | Archivo | Cómo se abre |
| --- | --- | --- |
| Codex | `$CODEX_HOME/clabe402.config.toml` (perfil aparte; tu `config.toml` no se toca) | `codex --profile clabe402` |
| Claude Code | Nada permanente: variables solo para ese proceso y un `--settings` temporal que se borra al salir | `claude --settings … --tools …` |
| OpenCode | Agrega solo el proveedor `clabe402` a `opencode.jsonc`/`opencode.json`, conservando comentarios y tus otros proveedores | `opencode mini --standalone --model clabe402/ID` (OpenCode 1: `opencode --model …`) |
| Grok Build | Agrega solo `[model.clabe402]` a `$GROK_HOME/config.toml` | `grok --model clabe402` |

- Antes de cambiar un archivo guarda una copia `<archivo>.clabe402-backup-AAAAMMDD-HHMMSS`. Si nada cambió, no escribe ni respalda.
- La llave nunca se escribe en archivos de otras apps: llega a la app como `CLABE402_API_KEY` (o `ANTHROPIC_AUTH_TOKEN` para Claude Code) solo en su proceso.
- Si un archivo no se puede leer bien (JSON o TOML roto) lo deja igual y no abre la app.
- No modifica `.bashrc`, `.zshrc`, perfiles de PowerShell ni los permisos o aprobaciones de las apps.
- Fuera de `clabe402`, cada app sigue con tu configuración de siempre.
- Tu sesión de Clabe402 vive en `~/.config/clabe402/config.json` (permisos 600).

## Variables

| Variable | Para qué |
| --- | --- |
| `CLABE402_URL` | Otro servidor (por defecto el de producción) |
| `CLABE402_API_KEY` | Usa esta llave sin guardarla |
| `CLABE402_MODEL` | Modelo por defecto |
| `CLABE402_PHONE` | Celular para cobros CoDi push |
| `CLABE402_CONTEXT` | Ventana de contexto si el catálogo no la dice |
| `CLABE402_CONFIG_DIR` | Carpeta de la sesión |
| `CLABE402_CODEX_BIN`, `CLABE402_CLAUDE_BIN`, `CLABE402_OPENCODE_BIN`, `CLABE402_GROK_BIN` | Ruta de cada app si no está en tu PATH |
| `CODEX_HOME`, `GROK_HOME`, `OPENCODE_CONFIG_DIR` | Se respetan igual que en cada app |
| `CLABE402_NO_OPEN` | No abrir el navegador (solo muestra la dirección) |
| `CLABE402_NO_TTY` | Comportarse como sin terminal (para scripts) |
| `CLABE402_GPU_WAIT_MS`, `CLABE402_GPU_POLL_MS` | Cuánto esperar a la GPU y cada cuánto revisar |
| `NO_COLOR` | Sin colores |

Sin terminal interactiva, `clabe402` no espera respuestas: si falta algo sale con un mensaje claro (código 2).

## Códigos de salida

`0` bien · `1` error · `2` falta sesión, saldo o una terminal · `3` la GPU no respondió a tiempo · `4` la app no está instalada · `130` cancelado con Ctrl+C. Si la app corre, `clabe402` devuelve el código de la app.

## Desarrollo (monorepo)

```sh
pnpm install
pnpm --filter clabe402 build
pnpm --filter clabe402 test     # usa apps falsas y un servidor falso en carpetas temporales
node apps/cli/dist/main.js --help
```

El catálogo de modelos viene de `GET /v1/models`. Cada modelo puede traer `context_length`, `max_output_tokens`, `always_on`, `default` e `interfaces` (`chat_completions`, `responses`, `messages`); la CLI no tiene modelos escritos en el código. La vinculación usa `POST /v1/device/authorize`, `/v1/device/token` y `/v1/device/cancel` (ver `docs/cli-universal.md`).

## Licencia

Propietaria. Copyright (c) 2026 Alexis Reyna, todos los derechos reservados. Solo se permite instalarla y ejecutarla para conectarse a Clabe402. Ver `LICENSE`.
