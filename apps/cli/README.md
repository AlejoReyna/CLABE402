# clabe402 (CLI)

Recarga saldo con CoDi desde la terminal (o desde Codex con `!clabe402 recargar`), espera a que la GPU esté lista y retoma tu sesión de Codex con modelos abiertos.

```sh
pnpm install && pnpm --filter @refillmx/cli build
alias clabe402="node $PWD/apps/cli/dist/main.js"

clabe402 login --phone 55XXXXXXXX        # pega tu llave sk-refill-… (o --voucher RFL-…)
clabe402 saldo
clabe402 recargar 20                      # push CoDi al teléfono guardado; --qr para QR; --centavo para $0.01 de prueba
clabe402 seguir                           # espera la GPU y retoma la última sesión de Codex de esta carpeta
clabe402 seguir --claude                  # lo mismo con Claude Code (claude --resume vía /v1/messages)
```

| Comando | Qué llama |
| --- | --- |
| `login` | `GET /v1/account/balance` (valida la llave), `POST /v1/vouchers/redeem` con `--voucher`; escribe `~/.config/clabe402/config.json` (600) y `~/.codex/clabe402.config.toml` |
| `recargar` | `POST /v1/charges/codi` (qr o push) y espera `CHARGE_PAID` en `GET /v1/events`. El webhook de Pey prende la GPU |
| `gpu` | `POST /v1/warmup` cada 7 s hasta `status: ready` con `checked_at` posterior al inicio |
| `seguir` | `gpu`, luego `codex fork <id> -p clabe402 "sigue…"` (sesión de ChatGPT; `resume` si ya era de clabe402) o una sesión nueva con resumen si el historial no cabe en 16k tokens. Con `--claude` hace lo mismo con Claude Code; ver docs/plan-claude-code.md |

Variables: `CLABE402_URL`, `CLABE402_API_KEY`, `CLABE402_PHONE`, `CLABE402_CODEX_BIN`, `CLABE402_NO_OPEN`, `CODEX_HOME`.
