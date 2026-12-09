# Terminal de canje (402)

Página estática con una terminal en el navegador para canjear vouchers de tokens y probar el gateway.
No tiene servidor propio: solo llama al gateway (`/v1/vouchers/redeem`, `/v1/account/balance`,
`/v1/chat/completions`, `/v1/models`, `/v1/charges/codi`). Incluye `privacidad.html`.

Comandos: `help`, `redeem CÓDIGO`, `balance`, `ask "…"` (o texto libre, con streaming), `connect kimi|opencode|continue|cursor|cline|zed|env`
(reutiliza `apps/ui/src/connect-config.ts`), `key`, `reset`, `logout`, `clear`, `privacy`.
Oculto: `402` (explica el flujo) y `402 --real` (crea un cobro CoDi real de $10 y avisa cuando se acredita).
Un enlace `https://…/#RFL-XXXX-XXXX-XXXX` deja el comando `redeem` escrito (el fragmento no viaja a ningún servidor).

## Crear vouchers

```sh
DATABASE_URL=… pnpm --filter api vouchers -- --count 20 --amount 10 --uses 1 --days 14 --campaign linkedin
```

Imprime los códigos una sola vez (en la base solo queda su SHA-256) y el gasto máximo (monto × usos × códigos).
Límites del canje: usos por código, 1 canje por código por red, `VOUCHER_MAX_PER_IP_DAY` (2) por red al día,
10 intentos por red por hora y 60 por minuto en total.

## Probar en local

```sh
pnpm install
pnpm --filter @refillmx/shared build
pnpm --filter api migrate        # con DATABASE_URL de tu Postgres local
pnpm --filter api dev            # gateway en :8787 (necesita .env)
pnpm --filter api vouchers -- --count 3
pnpm --filter terminal dev       # http://127.0.0.1:5174, /v1 va por proxy al gateway
```

## Publicar

```sh
VITE_GATEWAY_URL=https://TU-GATEWAY pnpm --filter terminal build   # sale en apps/terminal/dist
```

Sube `dist/` a cualquier hosting estático y agrega su origen al gateway: `TERMINAL_ORIGINS=https://tu-pagina`.
