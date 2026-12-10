# Chat web (Clabe402)

Chat para gente no técnica y devs, en celular y escritorio. Página estática: solo habla con el gateway.

- **Inicio:** saludo y 4 atajos (Estudiar, Escribir, Programar, Traducir) que rellenan el mensaje.
- **Hilos:** panel izquierdo (cajón en celular, columna desde 900 px). El historial vive solo en `localStorage`.
- **Tu saldo:** panel derecho (cajón, columna desde 1180 px): saldo en pesos, mensajes aproximados, consumo de hoy
  por modelo (`GET /v1/account/usage/today`), Recargar, Canjear voucher y Regalar (boleto dorado de `apps/ui`).
- **Sin saldo:** el gateway responde 402 con un cobro CoDi; el chat lo muestra dentro del hilo (QR, $20/$50/Otro,
  Voucher, «Esperando tu pago…»), consulta el saldo cada 3 s y al llegar el pago reintenta el último mensaje solo.
- **Cuenta:** al primer mensaje se crea una cuenta anónima (`POST /v1/demo/session`); su llave queda en el navegador.
  Un voucher abre una cuenta nueva (uno por cuenta; no se canjea si la cuenta ya tiene saldo).
  «Guarda tu saldo con tu correo» llama a `POST /v1/account/email`, que hoy responde 501 (enlace mágico pendiente).
- **Modelos:** Normal = primer modelo del catálogo (Qwen3.6); botón «Pro» = segundo (Qwen3.8), si existe.

## Probar en local

```sh
pnpm install && pnpm --filter @refillmx/shared build
pnpm --filter api dev        # gateway en :8787
pnpm --filter chat dev       # http://127.0.0.1:5175, /v1 va por proxy al gateway
```

Con `ALLOW_TEST_CENT=1` en el gateway aparece «$0.01 (prueba)» bajo «Otro».

Prueba de punta a punta (gateway de prueba con modelo y CoDi falsos, pago simulado por webhook firmado):

```sh
pnpm --filter chat build
cd apps/api && TEST_DATABASE_URL=… TEST_BROWSER=chromium CHAT_SHOTS=/tmp/capturas npx tsx --test tests/chat-browser.test.ts
```

## Publicar

**En producción lo sirve el propio gateway en `/chat/`** (el Dockerfile lo construye con `CHAT_BASE=/chat/`).
Mismo origen que `/v1`: no hace falta CORS ni otro hosting. Cada deploy a Lightsail lo actualiza.
Un voucher se comparte como `https://<gateway>/chat/#RFL-XXXX-XXXX-XXXX` (el código no viaja al servidor; abre
«Canjear voucher» con el código escrito).

En otro hosting estático:

```sh
VITE_GATEWAY_URL=https://TU-GATEWAY pnpm --filter chat build   # sale en apps/chat/dist
```

y agrega el origen de la página a `TERMINAL_ORIGINS` del gateway (CORS).
