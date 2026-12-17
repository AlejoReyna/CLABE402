# Chat web (Clabe402)

Chat para gente no técnica y devs, en celular y escritorio. Página estática: solo habla con el gateway.

- **Inicio:** saludo y 4 atajos (Estudiar, Escribir, Programar, Traducir) que rellenan el mensaje.
- **Hilos:** panel izquierdo (cajón en celular, columna desde 900 px). El historial vive solo en `localStorage`.
- **Tu saldo:** panel derecho (cajón, columna desde 1180 px): saldo en pesos, mensajes aproximados, consumo de hoy
  por modelo (`GET /v1/account/usage/today`), Recargar, Canjear voucher y Regalar (boleto dorado de `apps/ui`).
- **Sin saldo:** el gateway responde 402 con un cobro CoDi; el chat lo muestra dentro del hilo (QR, $20/$50/Otro,
  Voucher, «Esperando tu pago…»), consulta el saldo cada 3 s y al llegar el pago reintenta el último mensaje solo.
- **Cuenta:** el chat ya no crea cuentas anónimas. Se entra con un voucher (en el chat o en la portada) o con el
  pago de $0.01 de la portada; la llave queda en el navegador (`rfl.k`) y el gateway la valida en cada visita.
  «Guarda tu saldo con tu correo» llama a `POST /v1/account/email`, que hoy responde 501 (enlace mágico pendiente).
- **Artefactos HTML:** al terminar una respuesta con un bloque `html`, el chat lo muestra en vista previa, con
  alternancia a código, pantalla completa, descarga y copia. Carga en `artifact.html`, que tiene su propio CSP (permite
  CSS y JS en línea) y va en un `iframe` con `sandbox` sin `allow-same-origin`: no puede leer tu clave. El gateway
  repite el `sandbox` como cabecera para quien abra esa URL directamente.
- **Modelos:** los que publica `GET /v1/public/chat-models` (catálogo del gateway filtrado por
  `CHAT_VISIBLE_MODELS`). Con `CHAT_VISIBLE_MODELS=gemma-4-26b` solo aparece «Gemma 4 · 26B · A4B» y cada mensaje va
  a ese modelo, sin respaldo silencioso a otro.

## Modo exploración

`/chat/` es público aunque el gateway tenga `INVITE_REQUIRED=1`: cualquiera ve el chat, sus herramientas, el panel
de saldo y los comandos `npx clabe402`. Lo que gasta, cobra o lee una cuenta sigue exigiendo una llave válida en el
gateway (inferencia, recargas, GPU, eventos, hilos, administración); el navegador nunca autoriza nada.

Estados (`src/access.ts`; los decide `GET /v1/account/access` con la llave guardada):

| Estado | Cuándo | Qué puede hacer |
|---|---|---|
| `EXPLORATION` | Sin llave, llave revocada o pausada (corte del admin), o un pago de $0.01 que no ganó acceso | Navegar, escribir (el borrador se guarda), copiar comandos, canjear voucher. Enviar abre «Activa tu acceso anticipado». Saldo $0.00, recargas visibles pero desactivadas. |
| `ACTIVATING` | Canjeando un voucher, o un pago de $0.01 esperando su webhook (se consulta cada 5 s) | Igual que exploración; nada se habilita hasta que el gateway lo confirme. |
| `ACTIVE` | Llave válida con saldo | Chat, herramientas y recargas CoDi. |
| `INSUFFICIENT_BALANCE` | Llave válida con saldo menor a `MIN_CHAT_RESERVE` | Recargar; un mensaje recibe el 402 con su cobro CoDi dentro del hilo. |
| `EXPIRED` | Acceso anticipado vencido | Explorar; recargar $10 o más si el gateway lo permite (`can_topup`). |
| `UNAVAILABLE` | Llave válida pero el modelo del chat no está en el catálogo | Nada se envía ni se cobra. |

Cómo se entra desde exploración (siempre que el gateway confirme la llave; el navegador no autoriza nada):

- **Enviar un mensaje** abre el popup «Activa tu acceso anticipado» y conserva el borrador.
- **La píldora de saldo `$0.00`** abre ese mismo popup, que pide el código de 6 dígitos del correo o el código
  del voucher. Es la puerta visible para quien llega con un código: sin acceso válido no abre la recarga CoDi.
- El botón **«Saldo»** abre el panel de saldo, con los mismos formularios en línea (correo y voucher).
- Un enlace **`/chat/#RFL-XXXX-XXXX-XXXX`** abre el popup con el código ya escrito, tanto al cargar la página
  como si el chat ya estaba abierto (el fragmento cambia sin recargar; se borra de la URL y nunca viaja al servidor).

Al pedir el código por correo, el campo de 6 dígitos aparece en el mismo formulario (el botón pasa a «Entrar»).
Los refrescos automáticos (la ronda de acceso al cargar, el estado de la cuenta) no reconstruyen ese formulario
mientras escribes o mientras un envío está en curso, y si se reconstruye conserva tu correo y el paso en el que
ibas: antes el envío caía en el formulario ya destruido, se borraba lo tecleado y el campo del código nunca salía.

Un visitante **no** llama a inferencia, `/v1/gpu/status`, `/v1/warmup`, `/v1/events` ni `/v1/demo/session`: abrir
el chat nunca prende una GPU. Con un modelo bajo demanda (Gemma en Cloud Run) el chat tampoco consulta la GPU aunque
haya acceso; la GPU arranca con el primer mensaje de una cuenta válida (arranque en frío de varios minutos: el
primer intento puede responder 503/504 y no se cobra).

Configuración del gateway:

| Variable | Ejemplo | Efecto |
|---|---|---|
| `CHAT_VISIBLE_MODELS` | `gemma-4-26b` | Ids públicos (de `/v1/models`) que muestra el chat, en orden. Vacío = todo el catálogo, como antes. |
| `CHAT_DEFAULT_MODEL` | `gemma-4-26b` | Modelo preseleccionado; debe estar en `CHAT_VISIBLE_MODELS`. |
| `UPSTREAM_EXTRA_MODELS` | (ver `infra/gcp-gpu`) | Debe incluir el modelo visible; si falta, el chat lo muestra como no disponible. |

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
# Modo exploración (portada → chat, Gemma, recargas restringidas, canje sin autoenvío, 4 tamaños de pantalla):
pnpm --filter ui build
TEST_DATABASE_URL=… TEST_BROWSER=chromium EXPLORATION_SHOTS=/tmp/capturas npx tsx --test tests/chat-exploration-browser.test.ts
```

## Publicar

**En producción lo sirve el propio gateway en `/chat/`** (el Dockerfile lo construye con `CHAT_BASE=/chat/`).
Mismo origen que `/v1`: no hace falta CORS ni otro hosting. Cada deploy a Lightsail lo actualiza.
Un voucher se comparte como `https://<gateway>/chat/#RFL-XXXX-XXXX-XXXX` (el código no viaja al servidor; abre
«Activa tu acceso anticipado», o «Canjear voucher» con una cuenta activa, con el código escrito, también si el
chat ya estaba abierto y solo cambia el fragmento).

En otro hosting estático:

```sh
VITE_GATEWAY_URL=https://TU-GATEWAY pnpm --filter chat build   # sale en apps/chat/dist
```

y agrega el origen de la página a `TERMINAL_ORIGINS` del gateway (CORS).
