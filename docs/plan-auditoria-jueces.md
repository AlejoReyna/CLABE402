# Plan: acceso de auditor de solo lectura para el jurado y registro de llamadas a pey

Estado: implementado en la rama `claude/project-thread-gks2x7` (sin merge ni despliegue). Escrito el 13 de diciembre de 2026 contra `main` en `a6377f2`.

## Lo que quedó implementado

- Migración `apps/api/db/015_audit.sql`: tablas `pey_events` (solo inserción, trigger `pey_events_immutable`), `auditor_grants`, `auditor_sessions` y `auditor_access_log` (solo inserción), más el índice `ledger_topup_charge` para unir abonos con cobros.
- Registro de pey: `apps/api/src/adapters/pey-events.ts`, llamado desde `Charges` (cobros creados, rechazados, timeout, error) y `PaymentWebhook` (abonado, duplicado, firma inválida, inválido, monto distinto, sin cobro, ignorado, error). Nunca guarda el cuerpo del webhook, solo su sha256. Si falla, el pago sigue igual.
- API del auditor: `apps/api/src/http/audit.ts` y `apps/api/src/adapters/audit-store.ts`, montada en `/v1/audit`. Solo `GET` (más canjear y cerrar sesión), cada consulta en `BEGIN TRANSACTION READ ONLY` con `statement_timeout` de 3 s, columnas de lista cerrada y alias HMAC (`cuenta-…`, `cobro-…`) en vez de ids internos.
- Enlaces de juez: tarjeta "Acceso de jueces (solo lectura)" en la configuración del panel. Rutas `GET/POST /v1/admin/auditors`, `POST /v1/admin/auditors/:id/revoke` y `GET /v1/admin/auditors/:id/log`. Caducidad por defecto 21 de diciembre de 2026 a las 23:59 CDMX, máximo 30 días.
- Vista `/auditoria/` (`apps/admin/auditoria.html`, `apps/admin/src/auditoria.ts`): Resumen, Cadena de pagos, Registros de pey, Ledger e integridad, Estado, con filtros y exportación CSV o JSON de hasta 2000 filas.
- Pruebas: `apps/api/tests/audit.test.ts`. Operación: sección nueva en `docs/admin-operacion.md`.

Notas de operación:

- `pey_events` empieza a llenarse cuando se despliega. Los pagos de antes se ven en la cadena con el `transactionId` y el `webhook-id` que ya guarda el ledger.
- Los secretos de los enlaces se firman con la llave de admin (`ADMIN_API_KEY` o `ADMIN_TOKEN`). Si cambia esa llave, todos los enlaces de juez dejan de servir y hay que crear nuevos.
- Sin llave de admin configurada, `/v1/audit` responde 404.

## Resumen

Hoy el panel `/admin/` tiene un solo nivel de acceso: quien entra puede crear cuentas, ajustar saldos, crear vouchers (incluso cobros CoDi reales) y prender la GPU. Además, de las llamadas a pey solo queda rastro cuando un webhook abona saldo; los rechazos, duplicados y firmas inválidas no se guardan en ninguna tabla.

La propuesta tiene tres piezas:

1. **Un registro nuevo de eventos de pey** (`pey_events`, solo inserción), que guarda cada cobro que pedimos a pey y cada webhook que llega, con su resultado. Es lo más urgente, porque la evidencia solo se acumula desde que se despliega.
2. **Una API aparte para auditores** (`/v1/audit/*`), que solo responde `GET`, corre cada consulta dentro de una transacción `READ ONLY` de PostgreSQL y devuelve campos de una lista cerrada, con los datos personales ocultos.
3. **Un enlace personal por juez**, con caducidad y revocable, que abre una vista `/auditoria/` con la cadena cobro → webhook firmado → abono de saldo, el ledger, el consumo y la exportación a CSV o JSON. Cada consulta de cada juez queda registrada.

Nada de esto da al juez una vía para mover dinero, cambiar configuración ni gastar GPU, porque el auditor nunca toca el router de admin y la base rechaza cualquier escritura dentro de sus consultas.

## 1. Lo que hay hoy (verificado en el repo)

### Autenticación del panel

- El router de admin vive en `apps/api/src/http/admin.ts` y se monta en `/v1/admin` en `apps/api/src/http/app.ts:432-440`. La UI se sirve en `/admin/` desde `apps/api/src/index.ts:228-234`.
- El acceso es un código de 6 dígitos que se manda **a un único correo** (`ADMIN_2FA_EMAIL`, `apps/api/src/config.ts:125`), y luego una sesión de 12 h (`admin.ts:48-49`, `admin.ts:95-130`). Producción exige ese correo (`config.ts:169-170`).
- El middleware (`admin.ts:74-92`) solo pregunta si la sesión es válida. **No existe ningún rol**: la tabla `admin_sessions` no tiene columna de rol (`apps/api/db/013_admin_2fa.sql:14-21`). Cualquier sesión válida puede hacer todo.
- El límite es 600 solicitudes por hora por red (`admin.ts:76`).

Consecuencia: no se puede dar acceso al jurado reutilizando el login actual. Dar el correo o el código sería darle control total.

### Qué puede hacer hoy una sesión de admin (lo que un juez nunca debe poder hacer)

| Acción | Dónde | Riesgo si la tuviera un juez |
| --- | --- | --- |
| Crear cuentas con saldo inicial | `admin.ts:144-153`, `postgres.ts:1054-1078` | Crea saldo de la nada |
| Ajustar saldo de cualquier cuenta | `admin.ts:163-180` | Mueve dinero en el ledger |
| Crear vouchers gratis o lotes pagados | `admin.ts:206-245`; el lote pagado llama a pey en `admin.ts:217-219` | Regala saldo o genera cobros CoDi reales |
| Pausar, reactivar o resetear vouchers | `admin.ts:247-265` | Reabre códigos ya usados |
| Pausar cuentas o cambiar su routing | `admin.ts:155-161` | Tira el servicio a usuarios reales |
| Prender la GPU | `admin.ts:316-320` | Gasto de GPU |

### Qué se guarda de cada llamada a pey

- **Cobro pedido a pey** (`apps/api/src/adapters/pey.ts:34-65`, llamado desde `apps/api/src/application/charges.ts:166-172`). Se guarda una fila en `codi_charges` (`001_initial.sql:19-35`): monto, método, tipo, estado, `pey_charge_id`, `concept`, `reference`, `qr_payload`, `phone_digest`, fechas. Si pey rechaza el cobro, la fila queda `FAILED` (`postgres.ts` `markChargeFailed`) y el detalle solo va a la consola del contenedor (`pey.ts:51-55`), no a una tabla. No se guarda cuánto tardó pey ni el código HTTP.
- **Webhook de pey** (`apps/api/src/http/app.ts:930-940` → `apps/api/src/application/webhook.ts:94-130`). Se verifica la firma Standard Webhooks (`webhook.ts:97`) y se valida el esquema (`webhook.ts:73-85`). Solo si el resultado es un abono queda rastro:
  - `ledger_entries` con tipo `TOPUP_CODI`, `idempotency_key = "pey:" + transactionId` y `metadata_json = {charge_id, delivery_id}` (`postgres.ts:688-694`; acceso anticipado en `postgres.ts:722-727`).
  - `codi_charges` pasa a `PAID` con `paid_at` (`postgres.ts:702-703`).
  - **No queda rastro** de webhooks con firma inválida (`unauthorized`), esquema inválido, monto distinto (`mismatch`), sin cobro que coincida (`unmatched`), duplicados ni eventos ignorados. El middleware que guarda errores solo cubre `/v1/*` (`app.ts:136-149`) y el webhook está fuera de `/v1`.
  - Para lotes de vouchers pagados (`VOUCHER_FUND`), el pago marca el cobro `PAID` pero **no guarda el `transactionId` ni el `webhook-id`** en ninguna parte (`postgres.ts:679-685`).
- **Consumo del modelo**: `usage_logs` (`001_initial.sql:74-84`) y el cargo `USAGE_LLM` en el ledger. El panel de admin no tiene vista de `usage_logs` (no hay ruta en `admin.ts`).

### Registros de auditoría existentes

No hay registro de quién hizo qué en el panel. Lo más cercano:

- `ledger_entries` es solo inserción, protegido por un trigger (`001_initial.sql:55-63`), y los ajustes del admin quedan con `source: "admin_console"` (`postgres.ts` `adminAdjust`). Es una base sólida para mostrar al jurado.
- `request_errors` guarda ruta, código y hora de cada error de `/v1/*`, sin cuenta ni IP (`010_request_errors.sql`, `app.ts:133-149`).
- `admin_sessions.last_seen_at` (`013_admin_2fa.sql:18`) dice cuándo se usó una sesión, pero no qué consultó.

### Datos sensibles que hoy salen en las respuestas del admin

| Dato | Dónde sale | Por qué ocultarlo |
| --- | --- | --- |
| Correo de la cuenta | `toAdminAccount` en `postgres.ts:147-155` | Dato personal |
| Nombre y nota de quien fondea (`supporter_name`, `supporter_note`) | `adminListCharges`, `postgres.ts:1189-1209` | Texto libre de terceros |
| `code_hash` del voucher | `toAdminVoucher`, `postgres.ts:157-165` | Es el SHA-256 sin sal del código (`006_vouchers.sql:1-3`). Los vouchers de regalo `CLBE-XXXX-XXXX` tienen solo 40 bits (`domain/voucher.ts:14-18`), así que con el hash se puede recuperar un código sin canjear en horas con una GPU. Además el PATCH acepta prefijos del hash (`postgres.ts` `adminUpdateVoucher`). |
| `metadata_json` completo del ledger | `adminListLedger`, `postgres.ts:1211-1231` | Puede traer el motivo escrito a mano de un ajuste |
| Handle de la cuenta | varias | Algunos los elige la persona y son públicos en `/fund/:handle` |

Datos que no salen hoy y deben seguir sin salir: `qr_payload`, `phone_digest`, `payer_digest`, `recipient_email` de vouchers de regalo, `PEY_BANK_ACCOUNT_ID` (`config.ts:34`), llaves y secretos.

## 2. Cómo se crea y entrega el acceso a cada juez

**Recomendación: un enlace personal por juez, con caducidad, revocable, que se canjea por una sesión de auditor.**

Por qué no por correo: el envío usa SES y la documentación indica que en el entorno de pruebas de SES hay que verificar cada dirección (`docs/admin-operacion.md:9`). Mandar código a cada juez exigiría verificar sus correos uno por uno, y además el código actual solo acepta un destinatario (`admin.ts:70-71`). No pude verificar si la cuenta SES de producción sigue en modo de pruebas.

Flujo:

1. Alexis entra a `/admin/` como siempre y abre una sección nueva **Auditores**. Escribe una etiqueta (por ejemplo "Juez 3 · pey") y la caducidad (por defecto el 20 de diciembre de 2026, 23:59 CDMX).
2. El servidor genera un secreto de 32 bytes, guarda solo su hash y devuelve **una sola vez** un enlace: `https://www.clabe402.xyz/auditoria/#g=<secreto>`. El secreto va en el fragmento (`#`), así que no viaja en la URL al servidor, no aparece en registros del proxy ni en el encabezado Referer.
3. Alexis manda cada enlace por el canal privado del hackatón al juez correspondiente.
4. La página `/auditoria/` lee el fragmento, lo borra de la barra (`history.replaceState`) y hace `POST /v1/audit/auth/exchange`. El servidor devuelve una sesión de auditor de 12 h que vive en `sessionStorage`, igual que el admin hoy (`apps/admin/src/api.ts:12-16`).
5. El enlace se puede volver a usar hasta que caduque (si el juez cierra la pestaña, vuelve a abrirlo). Cada canje queda registrado.
6. **Revocar**: botón en la sección Auditores. Revocar el enlace revoca también sus sesiones abiertas al instante.

Tablas nuevas (migración `015_auditors.sql`):

```sql
CREATE TABLE IF NOT EXISTS auditor_grants (
  id uuid PRIMARY KEY,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  secret_hash text NOT NULL UNIQUE,      -- HMAC(ADMIN_TOKEN, secreto)
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS auditor_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES auditor_grants,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,       -- min(12 h, caducidad del enlace)
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
```

Las sesiones de auditor van en una tabla distinta de `admin_sessions` y con otro prefijo en el hash, así que un token de auditor nunca puede pasar el chequeo de `admin.ts:85`.

Rutas de admin nuevas (dentro del router de admin, solo para Alexis): `GET /v1/admin/auditors`, `POST /v1/admin/auditors`, `POST /v1/admin/auditors/:id/revoke`, `GET /v1/admin/auditors/:id/log`.

## 3. Cómo se garantiza el solo lectura del lado del servidor

Cinco capas, de la más fuerte a la más visible:

1. **Router separado.** `createAuditRouter` en `apps/api/src/http/audit.ts`, montado en `/v1/audit` antes de `app.route("/v1", authenticated)` (`app.ts:928`). No reutiliza ninguna ruta de `admin.ts`. La única ruta que acepta otro método es `POST /auth/exchange`.
2. **Solo `GET`.** El middleware responde `405` a cualquier otro método antes de autenticar.
3. **Transacción de solo lectura en la base.** Cada consulta del auditor corre dentro de `BEGIN TRANSACTION READ ONLY` con `SET LOCAL statement_timeout = '3s'`. Si por error una consulta intentara escribir, PostgreSQL la rechaza (`cannot execute ... in a read-only transaction`). El único `UPDATE` permitido, `last_seen_at`, se hace fuera de esa transacción en el middleware. Una capa más fuerte sería un rol de PostgreSQL con permiso `SELECT` sobre vistas; eso requiere crear credenciales en la base de producción, así que lo dejo para después del hackatón.
4. **Lista cerrada de campos.** Las respuestas del auditor no reutilizan `toAdminAccount` ni los tipos del admin. Cada endpoint arma su DTO campo por campo (ver sección 4), para que una columna nueva en el futuro no se filtre sola.
5. **Sin efectos secundarios.** Ninguna ruta de auditor llama a `triggerWarmup`, `charges.create` ni al proveedor del modelo. El estado de la GPU se lee del mismo valor en caché de 5 s que ya usa la ruta pública `/v1/gpu/status` (`apps/api/src/index.ts:58-60`, `app.ts:192-199`), que no prende la GPU.

Además: límite de 300 solicitudes por hora por sesión y 600 por red, páginas de máximo 200 filas, y la caducidad del enlace.

Pruebas que deben acompañar el cambio (en `apps/api/tests/audit.test.ts`):

- Cada ruta de `admin.ts` con un token de auditor responde `401`.
- Cada ruta de `/v1/audit/*` con `POST`, `PATCH`, `PUT` y `DELETE` responde `405`.
- Saldo, número de filas del ledger, cobros, vouchers y estado de la GPU no cambian después de recorrer todas las rutas de auditor.
- Ninguna respuesta de auditor contiene `@`, 10 dígitos seguidos, `sk-`, `whsec_`, `code_hash`, `qr_payload` ni `supporter_`.
- Un enlace revocado o caducado no canjea y sus sesiones dejan de valer al instante.

## 4. Qué se oculta o enmascara

| Dato | En la vista de auditor |
| --- | --- |
| Cuenta (id, handle) | Seudónimo estable: `cuenta-` + 6 hex de `HMAC(ADMIN_TOKEN, account_id)`. El juez puede seguir una cuenta por toda la vista sin saber quién es. |
| Correo, nombre visible | No se muestran |
| `supporter_name`, `supporter_note` | Solo "con nota" o "sin nota" |
| Teléfono, `phone_digest`, `payer_digest` | No se muestran. Para push se muestra solo el método. |
| `qr_payload`, `payment_url` | No se muestran. No pude verificar si el QR de CoDi trae la cuenta beneficiaria legible, así que lo trato como sensible. |
| `code_hash` y `gift_id` de vouchers | No se muestran. Se muestra un id opaco (`voucher-` + HMAC) y campaña, monto, usos y estado. |
| `recipient_email`, `sender_name`, `note` de vouchers de regalo | No se muestran |
| Motivo escrito de un ajuste del admin | Se muestra que hubo un ajuste manual, su monto y su fecha, sin el texto. Así el jurado ve que los ajustes existen y cuánto suman. |
| `pey_charge_id`, `transactionId`, `webhook-id` | **Sí se muestran completos.** Son la evidencia que un juez de pey puede cotejar en el sistema de pey. Por sí solos no permiten cobrar ni consultar nada sin la llave del comercio. |
| `PEY_BANK_ACCOUNT_ID`, llaves, secretos | Nunca |

El aviso de privacidad del chat dice qué se guarda y que los datos bancarios los ven el banco y el procesador de pagos (`apps/chat/privacidad.html`). No menciona que se mostrarán registros anónimos al jurado. Sugiero añadir una línea que lo diga antes de dar el primer enlace.

## 5. Registro de eventos de pey (lo nuevo que se guarda)

Tabla nueva, solo inserción, con el mismo trigger que el ledger (`001_initial.sql:55-63`):

```sql
CREATE TABLE IF NOT EXISTS pey_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  direction text NOT NULL CHECK (direction IN ('outbound_create', 'inbound_webhook')),
  charge_id uuid REFERENCES codi_charges,        -- NULL si el webhook no coincidió con ningún cobro
  method text,                                   -- qr | push | link
  event_type text,                               -- codi.qr.payment_received, etc.
  result text NOT NULL,                          -- created | rejected | timeout | credited | duplicate |
                                                 -- unauthorized | invalid | mismatch | unmatched | ignored
  http_status integer,                           -- lo que pey nos respondió, o lo que respondimos a pey
  latency_ms integer,
  amount_micros bigint,
  pey_charge_id text,                            -- id del QR o transactionId del push
  pey_transaction_id text,
  webhook_id text,                               -- encabezado webhook-id
  webhook_timestamp timestamptz,                 -- encabezado webhook-timestamp
  signature_valid boolean,
  body_sha256 text,                              -- huella del cuerpo crudo; el cuerpo no se guarda
  paid_at timestamptz,                           -- datePaid del webhook
  ledger_entry_id bigint,
  created_at timestamptz NOT NULL DEFAULT now()
);
```

Dónde se escribe:

- **Cobro saliente**: en `Charges.create` (`charges.ts:166-172`), alrededor de `provider.create`, con resultado `created`, `rejected` o `timeout`, el código HTTP y la latencia. Para eso `PeyHttp.create` (`pey.ts:50-56`) debe exponer el código HTTP en el error que ya lanza.
- **Webhook entrante**: en la ruta `app.ts:930-940`, después de `webhook.process`, con el resultado que ya devuelve (`unauthorized`, `invalid`, `mismatch`, `credited`, `duplicate`, `ignored`, `unmatched`). Para los que no pasan la firma se guarda solo la huella del cuerpo, el `webhook-id` y la hora, nunca su contenido, porque no sabemos quién lo mandó.

Reglas para no romper el cobro: la inserción es "fuego y olvido" con `.catch`, nunca cambia la respuesta a pey ni bloquea el abono. Un tope en memoria de 300 eventos inválidos por minuto (como `app.ts:135-141`) evita que alguien llene la tabla mandando webhooks falsos.

**No se guarda el cuerpo crudo del webhook.** El esquema actual descarta campos que no conoce (`webhook.ts:73-85`) y el webhook puede traer la cuenta del pagador (`webhook.ts:82-84`), que según el aviso de privacidad no debemos tener.

Limitación importante: **los pagos anteriores al despliegue no tendrán evento de webhook**. Para ellos la vista reconstruye la cadena con `codi_charges` y `ledger_entries` (que sí tienen `transactionId` y `delivery_id`) y lo marca como "anterior al registro detallado". Los lotes `VOUCHER_FUND` anteriores no tienen `transactionId` guardado en ningún lado (`postgres.ts:679-685`); el plan incluye empezar a guardarlo en el cobro.

## 6. Diseño de la vista de registros de pey

Página `/auditoria/` con cinco pestañas. Recomiendo hacerla como una segunda entrada de Vite dentro de `apps/admin` que reutilice la tabla, los filtros y la exportación del panel (`apps/admin/src/main.ts:80-120`, `main.ts:347-357`), en lugar de esconder botones en el panel completo: así el código de la vista de auditor no contiene ninguna llamada de escritura que alguien pueda reactivar.

### Pestaña 1: Resumen

Tarjetas con el periodo seleccionado:

- Cobros pedidos a pey, pagados, vencidos, rechazados por pey.
- Total cobrado por CoDi en MXN, separado en QR y push.
- Webhooks recibidos: abonados, duplicados rechazados sin abonar, firmas inválidas rechazadas, montos que no coincidían. Esto muestra en vivo los controles V-06 y V-07 de `therealmasterprompt.md` funcionando con tráfico real.
- Consumo del modelo: solicitudes, tokens y MXN descontados (de `usage_logs`).
- Comisión CoDi pagada: $0.00.

### Pestaña 2: Cadena de pagos (la principal)

Una fila por cobro, más recientes primero.

| Columna | Origen |
| --- | --- |
| Hora de creación | `codi_charges.created_at` |
| Cuenta | seudónimo |
| Tipo | `kind` (recarga, fondeo, lote de vouchers, acceso anticipado) |
| Método | `qr` / `push` / `link` |
| Monto MXN | `amount_micros` |
| Id de pey | `pey_charge_id` |
| Respuesta de pey al crear | `pey_events` saliente: código HTTP y latencia |
| Webhook | `webhook-id`, hora, "firma verificada", intentos (1 = normal, 2+ = pey reintentó y se rechazó el duplicado) |
| `transactionId` | `pey_events` o la llave `pey:<id>` del ledger |
| Abono | id del movimiento del ledger, saldo antes y después |
| Estado | pagado, pendiente, vencido, fallido |
| Tiempo pago → abono | `ledger.created_at - paid_at` |

Al abrir una fila se ve la cadena como línea de tiempo:

```
1. Cobro creado en Clabe402        13 dic 10:02:11   $20.00 MXN · QR
2. pey aceptó el cobro             13 dic 10:02:11   HTTP 200 · 412 ms · id 8f3…
3. Pago en la app bancaria          13 dic 10:03:40   datePaid de pey
4. Webhook firmado recibido        13 dic 10:03:41   webhook-id msg_… · firma válida · huella del cuerpo a91…
5. Saldo abonado                   13 dic 10:03:41   ledger #1042 · llave pey:<transactionId> · saldo $0.00 → $20.00
6. Webhook repetido por pey        13 dic 10:03:52   duplicado · no se abonó otra vez
7. Primer consumo con ese saldo    13 dic 10:04:05   $0.37 MXN · 1,204 tokens
```

Filtros: rango de fechas, método, tipo, estado, resultado del webhook ("solo duplicados", "solo firmas inválidas", "solo con abono"), monto.

### Pestaña 3: Webhooks

Lista de todos los `pey_events` entrantes, incluso los que no coincidieron con ningún cobro o no pasaron la firma. Columnas: hora, resultado, `webhook-id`, tipo de evento, monto, firma válida, cobro relacionado. Esta lista es lo que muestra que nadie puede abonarse saldo mandando un webhook falso.

### Pestaña 4: Ledger e integridad

- El ledger con seudónimos, tipo, monto, saldo después, llave de idempotencia y fecha.
- Un botón **Verificar integridad** que corre en solo lectura y responde con números:
  - Por cada cuenta, la suma de sus movimientos es igual a su saldo actual.
  - En cada cuenta, cada `balance_after` es el anterior más el monto.
  - Ningún saldo es negativo (`001_initial.sql:6` y `:47` ya lo impiden con `CHECK`).
  - Cada `TOPUP_CODI` tiene un cobro `PAID` con el mismo monto, y cada cobro `PAID` (salvo lotes de vouchers) tiene su abono.
  - El trigger que impide editar o borrar el ledger está activo (consulta a `pg_trigger`).
- Total de ajustes manuales del admin en el periodo, para que el jurado vea cuánto saldo no vino de CoDi.

### Pestaña 5: Estado del servicio

Estado de la GPU (el mismo de `/v1/gpu/status`), modelo activo, salud de la base y la tabla de errores agrupados que ya existe (`admin.ts:323-327`). Sin botón de calentar.

### Cómo demostrar que un pago fue real

En orden de fuerza:

1. **Cotejo con pey.** Si hay jueces de pey, pueden buscar el `transactionId` o el id del QR en su propio sistema y ver el mismo monto y hora. Es la prueba más fuerte y no necesita nada nuestro. No pude verificar si los jueces tienen acceso a ese sistema.
2. **Clave de rastreo y CEP de Banxico.** Los pagos CoDi se liquidan por SPEI, que genera una clave de rastreo verificable en el portal CEP de Banxico. No pude verificar si el webhook de pey incluye la clave de rastreo: el esquema actual no la lee (`webhook.ts:73-85`) y no encontré documentación de pey en el repo. Si Alexis confirma en un webhook real que viene, se puede guardar y mostrar.
3. **Firma verificada y huella del cuerpo.** La vista muestra que la firma Standard Webhooks se verificó con el secreto del comercio y la huella SHA-256 del cuerpo. El juez no puede volver a verificar la firma por su cuenta, porque para eso necesitaría el secreto, que nunca se comparte.
4. **Conciliación de totales.** El total de abonos `TOPUP_CODI` del periodo es igual a la suma de cobros pagados, y Alexis puede mostrar el mismo total en el estado de cuenta de la CLABE (fuera de la app, con los datos bancarios tapados).
5. **Pago en vivo.** El juez paga $10 desde su app bancaria y ve su cobro aparecer en la cadena en segundos. Combina bien con los vouchers de la campaña de jurado que ya existen (`PRIORITY_CAMPAIGNS`, `config.ts:75-77`).

### Exportación

Botones CSV y JSON sobre las filas filtradas, reutilizando `exportCsv` y `exportJson` (`main.ts:347-357`). La exportación también lleva seudónimos y nunca incluye campos ocultos, porque sale del mismo DTO del servidor. Cada exportación queda registrada.

## 7. Registro de lo que hace cada juez

Tabla `auditor_access_log` (solo inserción): `grant_id`, `session_id`, ruta, parámetros de la consulta (solo los de una lista: fechas, filtros, página), código HTTP, filas devueltas, huella de la red como en `admin.ts:43-46`, hora. Se escribe en el middleware del router de auditor, también para canjes de enlace fallidos.

En la sección Auditores del admin, Alexis ve por juez: cuándo canjeó el enlace, última actividad, cuántas consultas y exportaciones hizo, y la lista detallada.

## 8. Riesgos

| Riesgo | Qué lo limita |
| --- | --- |
| Un enlace se filtra a un competidor | Es personal, caduca, se revoca al instante y solo permite leer datos sin personas identificables. Lo peor que ve un tercero es el volumen del negocio. El registro de acceso muestra si alguien lo usó desde una red rara. |
| Una ruta de auditor escribe por error | Transacción `READ ONLY` en la base y pruebas que comparan el estado antes y después. |
| Consultas pesadas que frenan la base de producción | Páginas de 200, `statement_timeout` de 3 s, límite por sesión. La verificación de integridad recorre todo el ledger; con el volumen de un hackatón debería tardar poco, pero no pude medirlo contra la base real. |
| Tocar el camino del pago días antes del jurado | La escritura en `pey_events` es fuego y olvido y nunca cambia la respuesta. Las pruebas actuales de webhook (V-06, V-07) deben seguir pasando sin cambios. Es el único cambio del plan que toca el flujo de dinero. |
| Recuperar códigos de voucher desde el hash | El auditor nunca recibe `code_hash`. Fuera de este plan, conviene que el admin tampoco lo muestre completo. |
| Reidentificar personas por montos y horas | Con pocos usuarios, un juez que pagó a una hora puede reconocer su propia fila, que es lo deseado. Para terceros, el seudónimo no se puede revertir sin `ADMIN_TOKEN`. |
| Aviso de privacidad incompleto | Añadir la línea sobre el jurado antes del primer enlace. |

## 9. Esfuerzo y qué cabe antes del 15 de diciembre

Estimaciones para una persona con Claude, incluyendo pruebas:

| Pieza | Esfuerzo | Prioridad |
| --- | --- | --- |
| A. Migración `015`: `pey_events`, `auditor_grants`, `auditor_sessions`, `auditor_access_log` | 1 h | P0 |
| B. Escribir `pey_events` desde `Charges.create` y la ruta del webhook, y guardar el `transactionId` de lotes de vouchers | 2–3 h | P0, desplegar primero: la evidencia empieza a contar desde ese momento |
| C. Router `/v1/audit` de solo `GET`, transacción de solo lectura, DTOs con seudónimos, canje de enlace, límites, registro de acceso | 3–4 h | P0 |
| D. Rutas y sección Auditores en el admin (crear, revocar, ver actividad) | 2 h | P0 |
| E. Página `/auditoria/`: Resumen, Cadena de pagos y exportación | 3–4 h | P0 |
| F. Pestañas Webhooks, Ledger con verificación de integridad y Estado | 2–3 h | P1 |
| G. Pruebas de seguridad de la sección 3 | 2 h | P0, van junto con C |
| H. Línea en el aviso de privacidad y una sección para el jurado en `docs/ENTREGA.md` | 30 min | P0 |
| I. Rol de PostgreSQL de solo lectura, clave de rastreo y CEP | depende de pey y de la base | Después del hackatón |

Lo P0 suma unas 14 a 16 horas. Antes del 15 cabe todo lo P0 si se empieza hoy, en dos PR:

1. **PR 1, mañana temprano:** A + B con sus pruebas. Pequeño, solo agrega registros, y conviene desplegarlo cuanto antes para que los pagos de los días de jurado ya queden con su cadena completa.
2. **PR 2:** C + D + E + G + H. Se puede desplegar el 15 aunque F quede para el 16 o 17, porque el jurado evalúa del 15 al 19.

Validación antes de cada merge: la matriz de `therealmasterprompt.md`, sección 7, en especial V-01, V-02, V-06, V-07 y V-13.

## 10. Lo que no pude verificar

- Qué campos trae de verdad el webhook de pey además de los que lee el esquema (`webhook.ts:73-85`), en particular si incluye la clave de rastreo SPEI o datos del pagador.
- Si `qr_payload` contiene la cuenta beneficiaria en texto legible.
- Si la cuenta SES de producción sigue en modo de pruebas.
- El volumen real de la base de producción y cuánto tardaría la verificación de integridad.
- Si los jueces tienen acceso al sistema de pey para cotejar ids, y si las reglas del hackatón dicen algo sobre compartir registros con el jurado.
- Nada de esto se probó contra producción: solo leí el código de `main` en `a6377f2`.
