# CLI universal: `npx clabe402`

Un solo comando abre Codex, Claude Code, OpenCode o Grok Build contra el gateway de Clabe402 (Antigravity aparece en la lista, pero su CLI `agy` solo habla la API de Gemini, así que `clabe402 antigravity` solo lo explica y no cambia nada). Vive en `apps/cli` (paquete npm `clabe402`) y reutiliza las rutas que ya existían: saldo, vouchers, cobros CoDi, `/v1/models`, `/v1/gpu/status` y `/v1/warmup`. Lo nuevo en el servidor es solo la vinculación de terminal.

## Flujo

1. `clabe402 codex` busca el ejecutable (`PATH` o `CLABE402_CODEX_BIN`). Si no está, muestra cómo instalarlo y sale con código 4 sin pedir credenciales ni tocar archivos.
2. Sesión: reutiliza la llave guardada si `GET /v1/account/balance` la acepta; si no, pregunta cómo acceder (vincular, voucher, API key o CoDi).
3. Modelo: el que pidas con `--modelo`, el que guardaste con `clabe402 modelos --usar`, o el `default` del catálogo, siempre que sirva para la interfaz de la app.
4. Saldo: si es cero, ofrece recargar (en una terminal) o sale con código 2.
5. GPU: si el modelo no está siempre encendido y `GET /v1/gpu/status` no dice `ready`, espera con `POST /v1/warmup`, que el servidor solo acepta si la cuenta puede pagar. `doctor`, `saldo`, `modelos`, el menú y la configuración nunca llaman a warmup.
6. Escribe la configuración de la app (respaldo, escritura atómica, idempotente) y la abre con stdio heredado, en la misma carpeta, devolviendo su código de salida.

## Vinculación de terminal (estilo RFC 8628)

| Ruta | Quién | Qué hace |
| --- | --- | --- |
| `POST /v1/device/authorize` | Terminal, pública | Crea la solicitud: `device_code` (32 bytes aleatorios, solo se guarda su sha256), `user_code` `XXXX-XXXX` (20 consonantes), vence en 5 minutos, `interval` 5 s. 10 por IP cada 10 min, 120 por minuto en total |
| `POST /v1/device/token` | Terminal, pública | `authorization_pending`, `slow_down`, `access_denied`, `expired_token` o, una sola vez, `{api_key, handle, balance_mxn}` |
| `POST /v1/device/cancel` | Terminal, pública | Ctrl+C mientras espera |
| `POST /v1/device/lookup\|approve\|deny` | Navegador con su llave (Bearer) | Revisa, aprueba o rechaza. Exige Origin propio, 10 por minuto por cuenta y 20 por IP |
| `POST /v1/account/keys/current/revoke` | Terminal | `logout`; solo revoca llaves creadas por vinculación |

- La aprobación y el consumo ocurren en una transacción con `SELECT … FOR UPDATE`; la base rechaza solicitudes de más de 5 minutos. Seis consultas en paralelo producen una sola llave.
- La llave nueva pertenece a la misma cuenta (no crea saldo ni cuentas) y se guarda como hash, igual que las demás (`api_keys.created_via = 'terminal'`).
- La página `/vincular` recibe el código en el fragmento (`#XXXX-XXXX`), que el navegador no envía al servidor, lo borra de la barra de direcciones y no decide nada hasta que la persona elige Aprobar o Rechazar.
- La CLI arma la dirección con su propio servidor configurado; nunca abre una URL que mande el servidor.
- Migración: `apps/api/db/014_device_authorizations.sql` (se aplica sola al arrancar el contenedor).

## Página "Configurar en otra app"

Con `CLI_NPX_ENABLED=1`, `/v1/public/config` responde `cli_npx: true` y cada pestaña muestra solo `$ npx clabe402 <app>` con su botón Copiar (copia exactamente `npx clabe402 <app>`), la nota de primera vez y "Configuración manual avanzada" plegada, con la configuración manual de siempre y cómo volver a la normalidad. Con `0` (por defecto) la página se ve como antes.

## Variables nuevas

| Variable | Dónde | Por defecto |
| --- | --- | --- |
| `CLI_NPX_ENABLED` | Gateway | `0` |

Las de la CLI están en `apps/cli/README.md`.

## Probar en local

```sh
pnpm install
pnpm --filter @refillmx/shared build && pnpm --filter ui build
export TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres
DATABASE_URL="$TEST_DATABASE_URL" pnpm --filter api migrate
pnpm -r typecheck
pnpm --filter clabe402 test
pnpm --filter api test                       # TEST_BROWSER=chromium para las pruebas de navegador
pnpm --filter api exec tsx --test tests/device-link.test.ts tests/cli-link-browser.test.ts
```

Contra un gateway local: `CLABE402_URL=http://127.0.0.1:8787 node apps/cli/dist/main.js doctor`.

## Publicar en npm (lo hace Alexis)

La licencia es propietaria, con todos los derechos reservados: `"license": "UNLICENSED"` y `apps/cli/LICENSE`.

1. Sube `version` en `apps/cli/package.json`.
2. Revisa el contenido: `cd apps/cli && pnpm build && npm pack --dry-run` (solo `dist/`, `README.md`, `LICENSE` y `package.json`).
3. Prueba el tarball fuera del monorepo: `npm pack`, luego en una carpeta vacía `npm i ./clabe402-X.Y.Z.tgz && npx clabe402 --version`.
4. `npm login` con la cuenta dueña del nombre y `npm publish` desde `apps/cli` (hay `publishConfig.access = public`).
5. Activa los comandos en la web: `CLI_NPX_ENABLED=1` en el entorno del gateway y despliega.
