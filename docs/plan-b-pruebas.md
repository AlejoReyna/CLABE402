# Plan B: seguir probando Clabe402 con otro agente

Para cuando a Claude se le acabe el uso. Esta guía es para cualquier agente (Codex, Kimi Code, opencode…) o persona que tenga el repo. Está escrita para seguirse en orden. Todo lo que gasta dinero o toca producción está marcado con ⚠️ y necesita el OK de Alexis.

## 0. Contexto en 30 segundos

- Rama: `claude/project-thread-gay604`, PR 22. Contiene la CLI `apps/cli` (`clabe402`), el webhook que prende la GPU al pagar, `/v1/messages` para Claude Code y las guías `docs/conectar-codex.md` y `docs/plan-claude-code.md`.
- Flujo a probar: se acaba el uso → `!clabe402 recargar` dentro de Codex o Claude Code → pago CoDi (push o QR) → webhook de Pey → la GPU g6e se prende (~2.5 min) → `clabe402 seguir` (Codex) o `clabe402 seguir --claude` (Claude Code) retoma la sesión con el modelo abierto.
- Producción: Lightsail. Se despliega solo al hacer push a `main` (`.github/workflows/deploy-api.yml`, primero corre CI).

## 1. Probar en local (no gasta nada)

Requisitos: Node 22, pnpm, Postgres 16.

```sh
pnpm install
pnpm --filter @refillmx/shared build
# Postgres de prueba (ajusta la ruta de initdb/pg_ctl si hace falta)
initdb -D /tmp/pgdata -U postgres && pg_ctl -D /tmp/pgdata -o "-p 5433 -k /tmp" start
export TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5433/postgres

pnpm -r typecheck
pnpm --filter @refillmx/cli test
cd apps/api && npx tsx --test tests/messages.test.ts tests/cli-topup.test.ts
```

`cli-topup.test.ts` corre la CLI real (`recargar --centavo --push … --esperar-gpu`) contra un gateway con Pey y GPU falsos y simula el webhook. `messages.test.ts` cubre la traducción para Claude Code. La prueba `invite-gate` "redeeming a voucher sets an HttpOnly cookie…" falla también en `main` (necesita `apps/ui/dist`); no es de este PR.

## 2. Instalar la CLI en la Mac

```sh
pnpm --filter @refillmx/cli build
alias clabe402="node $(pwd)/apps/cli/dist/main.js"      # o: cd apps/cli && npm link
clabe402 login --phone 55XXXXXXXX                       # pega la llave sk-refill-… cuando la pida (nunca como argumento)
clabe402 saldo
```

`login` también escribe el perfil de Codex en `~/.codex/clabe402.config.toml`. Para otra URL: `--url` o `CLABE402_URL`.

## 3. ⚠️ Desplegar (necesita OK de Alexis)

1. CI verde en el PR 22.
2. Alexis pone en GitHub → Settings → Environments → production → Variables: `ALLOW_TEST_CENT=1` (sin esto no hay cobros de $0.01; el mínimo es $10).
3. Merge del PR 22 a `main`. El workflow "Deploy API" despliega solo; revisa que termine verde en Actions.
4. Comprueba: `curl -s <URL>/v1/public/config` muestra `"allow_test_cent":true` y `clabe402 saldo` funciona.

## 4. ⚠️ Prueba de un centavo (prende la GPU unos minutos)

```sh
clabe402 recargar --centavo --push --esperar-gpu    # push CoDi al teléfono guardado
# o con QR: clabe402 recargar --centavo --qr --esperar-gpu
```

Qué debe pasar, en orden:
1. Llega el push al teléfono (o se abre el QR). Si el push no llega, repite con `--qr`: el push de Pey nunca se ha probado con dinero real.
2. Al pagar, la CLI dice que se acreditó (`CHARGE_PAID`).
3. "Prendiendo la GPU…" y luego "GPU lista" en ~2.5 min. Si dice sin capacidad (`InsufficientInstanceCapacity`), avisa a Alexis: no hay g6e en la zona.
4. No apagues nada a mano: la GPU se apaga sola tras 30 min sin uso.

## 5. Escena completa con Codex

```sh
codex                       # trabajar hasta que salga "You've hit your usage limit"
!clabe402 recargar          # dentro de Codex
/exit
clabe402 seguir             # espera la GPU y corre codex fork <id> -p clabe402 (o resume si ya era de clabe402)
```

Si la sesión no cabe en 16k tokens, `seguir` abre una nueva con resumen (`--resume` lo fuerza a retomar, `--resumen` fuerza el resumen).

## 6. Escena con Claude Code

Igual que la 5, pero al final `clabe402 seguir --claude`. Detalles y límites en `docs/plan-claude-code.md`. El `!clabe402 recargar` dentro de Claude Code no se ha probado con pago real.

## 7. Si algo falla

| Síntoma | Qué revisar |
| --- | --- |
| 402 aunque pagaste | `clabe402 saldo`; el webhook `/webhooks/pey` debe responder `credited` (logs de Lightsail) |
| 503/529 "gpu_warming_up" mucho rato | `clabe402 gpu`; capacidad g6e en us-east-2 (ver memoria arranque-frio-gpu) |
| Codex se queja del perfil | Codex ≥0.134 usa el archivo `~/.codex/clabe402.config.toml`, no `[profiles.x]` |
| Claude Code "Autocompact is thrashing" | Debe tener `CLAUDE_CODE_MAX_OUTPUT_TOKENS=4096`; `seguir --claude` ya lo pone |
| Claude Code muestra un aviso sobre llaves de Anthropic al correr `seguir --claude` y no deja seguir (visto por Alexis el 10 dic, con sesión de claude.ai iniciada) | Pendiente. Probable choque entre `ANTHROPIC_AUTH_TOKEN` (lo pone `seguir --claude`) y el login de claude.ai o una llave guardada con `/login`. Falta el texto exacto del aviso y el comando que lo destrabó para arreglarlo en `apps/cli/src/claude.ts` |
| Cobro de $0.01 rechazado | Falta `ALLOW_TEST_CENT=1` en production y volver a desplegar |

## Reglas

- No gastar dinero real ni dejar la GPU prendida sin avisarle a Alexis.
- No tocar producción sin su OK.
- La llave nunca va como argumento ni en commits; el teléfono tampoco se sube al repo.
