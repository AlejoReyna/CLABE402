import { callout, code, endpoint, heading, metaStrip, table, tabs } from "../components";

const reply402Qr = `{
  "error": {
    "message": "Recarga saldo en MXN y vuelve a enviar la solicitud.",
    "type": "insufficient_quota",
    "code": "payment_required",
    "param": null,
    "balance_mxn": "0.050000",
    "required_mxn": "0.100000",
    "charge": {
      "id": "00000000-0000-4000-8000-000000000402",
      "method": "qr",
      "amount_mxn": "20.000000",
      "status": "PENDING",
      "qr_payload": "<payload-codi-ejemplo>",
      "payment_url": null,
      "expires_at": "2026-12-13T18:30:00Z"
    }
  }
}`;

const reply402Null = `{
  "error": {
    "message": "Recarga saldo en MXN y vuelve a enviar la solicitud.",
    "type": "insufficient_quota",
    "code": "payment_required",
    "param": null,
    "balance_mxn": "0.050000",
    "required_mxn": "0.100000",
    "charge": null
  }
}`;

const balanceJson = `{
  "handle": "dev-ejemplo",
  "routing_mode": "manual",
  "codi": {
    "confirmed_topups_mxn": "20.000000",
    "estimated_savings_mxn": "1.100000"
  },
  "usage_stats": {
    "samples": 3,
    "avg_cost_mxn": "0.042000",
    "last": {
      "model": "gemma-4-26b",
      "prompt_tokens": 180,
      "completion_tokens": 95,
      "cost_mxn": "0.002206",
      "created_at": "2026-12-13T17:12:00Z"
    }
  },
  "balance_mxn": "19.874000",
  "low_balance_threshold_mxn": "2.000000",
  "recent": [
    {
      "type": "USAGE_LLM",
      "amount_mxn": "-0.002206",
      "balance_after_mxn": "19.874000",
      "created_at": "2026-12-13T17:12:00Z"
    },
    {
      "type": "TOPUP_CODI",
      "amount_mxn": "20.000000",
      "balance_after_mxn": "20.000000",
      "created_at": "2026-12-13T17:00:00Z"
    }
  ],
  "pending_charge": null,
  "event_cursor": "42"
}`;

const accessJson = `{
  "state": "active",
  "balance_mxn": "19.874000",
  "trial": {
    "method": "voucher",
    "expires_at": null
  },
  "can_chat": true,
  "can_topup": true
}`;

const usageTodayJson = `{
  "total_mxn": "0.126000",
  "models": [
    {
      "model": "gemma-4-26b",
      "requests": 3,
      "prompt_tokens": 920,
      "completion_tokens": 410,
      "cost_mxn": "0.010201"
    }
  ]
}`;

const chargeQrCurl = `curl -sS -i -X POST "https://www.clabe402.xyz/v1/charges/codi" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "method": "qr",
    "amount_mxn": 20
  }'`;

const chargePushCurl = `# phone_mx debe ser de 10 dígitos mexicanos (número ficticio en el ejemplo)
curl -sS -i -X POST "https://www.clabe402.xyz/v1/charges/codi" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "method": "push",
    "amount_mxn": 20,
    "phone_mx": "5500000000"
  }'`;

const chargeLinkCurl = `# Requiere PUBLIC_ORIGIN configurado en el servidor
curl -sS -i -X POST "https://www.clabe402.xyz/v1/charges/codi" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "method": "link",
    "amount_mxn": 20
  }'`;

const chargeReply201 = `{
  "id": "00000000-0000-4000-8000-000000000403",
  "method": "qr",
  "amount_mxn": "20.000000",
  "status": "PENDING",
  "qr_payload": "<payload-codi-ejemplo>",
  "payment_url": null,
  "expires_at": "2026-12-13T18:36:00Z"
}`;

export const pay402 = (): string => `
<h1>Pagos con CoDi y HTTP 402</h1>
<p class="lead">
  Desde que envías una solicitud hasta que ves el movimiento exacto en MXN, cada operación sigue una contabilidad auditable:
  reserva previa, liquidación por uso real y liberación del remanente.
</p>

${heading("pagos-402", "ciclo-cobro", "1. Del envío al cargo exacto en MXN")}
<ol class="flow">
  <li><strong>Reserva previa:</strong> antes de llamar al modelo, el gateway calcula una estimación con el tamaño de tu prompt, el límite de salida, el mínimo configurado y, si pediste búsqueda web, el tope de llamadas de herramienta web. Aparta ese monto temporalmente (la reserva caduca a los 16 minutos) y emite el evento SSE <code>WORKING</code>.</li>
  <li><strong>Ejecución del modelo:</strong> si el saldo disponible (saldo menos reservas activas) cubre la reserva, la solicitud se envía al modelo. Si no alcanza, responde <code>HTTP 402</code> sin llamar al modelo.</li>
  <li><strong>Liquidación por uso real:</strong> al concluir, el servidor cobra solo los tokens reales de entrada y salida más las llamadas de herramienta web efectivamente ejecutadas (sin cobrar llamadas cacheadas, duplicadas en el mismo turno, fallidas ni las herramientas gratuitas <code>current_time</code> y <code>calculate</code>). El remanente reservado se libera y el saldo nunca queda negativo.</li>
  <li><strong>Falla antes de entregar salida:</strong> si el proveedor falla o expira antes de emitir salida o herramientas, la reserva se libera completa (<code>THREAD_FAILED</code>) sin cargo.</li>
</ol>

${heading("pagos-402", "calculo", "2. Tarifas y cálculo ilustrativo")}
<p>
  Consulta siempre los precios vigentes de cada modelo en <code>pricing_mxn_per_million.input</code> y
  <code>pricing_mxn_per_million.output</code> dentro de <code>GET /v1/models</code> (o <code>GET /v1/public/chat-models</code> para el chat).
  La estimación previa sirve solo para la reserva; el cargo final usa el consumo real:
</p>
${code(
  "Fórmula ilustrativa (unidades en MXN)",
  `costo_tokens_mxn = (prompt_tokens / 1_000_000) * pricing_input_mxn
                 + (completion_tokens / 1_000_000) * pricing_output_mxn

# Ejemplo ilustrativo con tarifa ficticia:
# input = 5.000000 MXN/1M, output = 15.000000 MXN/1M
# 2,000 tokens entrada + 500 tokens salida:
# (2,000 / 1,000,000) * 5.00 + (500 / 1,000,000) * 15.00
# = 0.010000 + 0.007500 = 0.017500 MXN
# Si además hubo 1 búsqueda web cobrada, se suma su tarifa unitaria configurada.`,
  { highlight: false }
)}

${callout(
  "<strong>Streaming, desconexión y cancelación (comportamiento verificado):</strong> " +
    "<ul>" +
    "<li>Si un stream entrega texto o llamadas a herramientas pero termina sin bloque final <code>usage</code>, el servidor liquida una estimación basada en caracteres entregados (<code>ceil(chars / 3)</code> para salida).</li>" +
    "<li>En streaming normal, si desconectas después de haber recibido salida, se liquida lo entregado; si desconectas antes de recibir salida, se libera la reserva.</li>" +
    "<li>En streams reanudables (<code>X-Clabe402-Events: 1</code>), cerrar la pestaña solo desconecta el lector y no aborta al modelo; para detenerlo debes cancelar explícitamente con <code>POST /v1/chat/streams/:id/cancel</code> (y aun así se cobra lo ya generado o buscado antes de cancelar). <strong>Nunca asumas que cerrar una pestaña cancela un cargo.</strong></li>" +
    "</ul>",
  "warn"
)}

${heading("pagos-402", "respuesta-402", "3. Qué devuelve HTTP 402 Payment Required")}
<p>
  En <code>POST /v1/chat/completions</code> y <code>POST /v1/responses</code>, el error usa el formato de OpenAI con
  <code>type: "insufficient_quota"</code> y <code>code: "payment_required"</code>. En <code>POST /v1/messages</code> se adapta a
  <code>type: "billing_error"</code> (ver <a href="#/messages">Messages</a>). Todos los montos en JSON son cadenas de <strong>seis decimales</strong>.
</p>
${tabs("pay402-variants", [
  {
    label: "Con cobro sugerido (charge)",
    body: code("HTTP 402 · ejemplo ilustrativo", reply402Qr),
  },
  {
    label: "Sin cobro adjunto (charge: null)",
    body: `${code("HTTP 402 · charge null", reply402Null)}
    <p><code>charge</code> llega en <code>null</code> cuando se alcanzó el límite de cobros automáticos (6/min por cuenta) o el proveedor de cobros no estuvo disponible en ese instante. En ese caso, revisa primero <code>pending_charge</code> en <a href="#/saldo"><code>GET /v1/account/balance</code></a> antes de crear otro cobro en <a href="#/recargas"><code>POST /v1/charges/codi</code></a>.</p>`,
  },
])}

${heading("pagos-402", "verificacion-pey", "4. Acreditación y cumplimiento")}
<ul>
  <li>Al autorizar el cobro en tu banco, el servidor recibe la notificación firmada de Pey por un webhook interno, verifica la firma criptográfica sobre el cuerpo original y aplica una llave de idempotencia por transacción para evitar dobles abonos.</li>
  <li>Las recargas compran <strong>créditos de cómputo de Clabe402</strong> consumibles únicamente en el servicio de inferencia; no son retirables en efectivo ni se dispersan a cuentas de terceros.</li>
  <li>Puedes confirmar la acreditación en Kubo, en el chat web, escuchando <code>CHARGE_PAID</code> en <a href="#/eventos"><code>GET /v1/events</code></a> o consultando <a href="#/saldo"><code>GET /v1/account/balance</code></a>.</li>
</ul>

${heading("pagos-402", "reintento", "5. Cómo reintentar sin duplicar cargos")}
<ol>
  <li><strong>En el chat web:</strong> si el 402 ocurrió dentro de un hilo activo y pagas ahí mismo mientras el flujo sigue abierto, el chat puede reintentar automáticamente ese mensaje pausado.</li>
  <li><strong>En tus clientes API propios:</strong> espera a confirmar la acreditación (<code>CHARGE_PAID</code> o <code>balance_mxn &gt;= required_mxn</code>) y reenvía la solicitud <strong>una sola vez</strong> con la misma llave <code>sk-refill-…</code>.</li>
  <li>Evita bucles automáticos de reintento ante 402 y no reenvíes solicitudes de estado incierto (por ejemplo, tras un corte de red a mitad de respuesta) sin revisar antes tu historial.</li>
  <li><strong>CLI vs API:</strong> <code>npx clabe402 seguir</code> retoma la conversación local del editor en una nueva sesión; no repite automáticamente la petición HTTP que devolvió 402.</li>
</ol>`;

export const balance = (): string => `
<h1>Cuenta y saldo</h1>
<p class="lead">
  Separa el estado de tu acceso, tu saldo disponible, tus movimientos del libro mayor y tu consumo diario en tres endpoints autenticados.
</p>

${heading("saldo", "account-access", "1. Estado del acceso")}
${endpoint("GET", "https://www.clabe402.xyz/v1/account/access")}
${metaStrip(["Auth: Bearer sk-refill-…", "Límite: 60/min por cuenta", "Sin consumo de saldo"])}
<p>Úsalo para saber si la cuenta puede chatear (<code>can_chat</code>), si puede recargar con CoDi (<code>can_topup</code>) y si tiene vigencia de acceso anticipado.</p>
${code("Respuesta 200 OK (ejemplo ilustrativo)", accessJson)}
${table(
  ["Campo", "Valores / tipo", "Significado"],
  [
    ["<code>state</code>", "<code>active</code> | <code>insufficient_balance</code> | <code>expired</code> | <code>pending</code> | <code>not_granted</code>", "Estado efectivo del acceso y saldo disponible."],
    ["<code>balance_mxn</code>", "string (6 decimales)", "Saldo gastable actual (saldo menos reservas activas), mínimo <code>0.000000</code>."],
    ["<code>trial</code>", "<code>{ method, expires_at }</code> | <code>null</code>", "Información del acceso anticipado si aplica (<code>voucher</code>, <code>qr</code> o <code>push</code>)."],
    ["<code>can_chat</code>", "boolean", "<code>true</code> solo cuando <code>state === \"active\"</code>."],
    ["<code>can_topup</code>", "boolean", "<code>true</code> en <code>active</code>, <code>insufficient_balance</code> y <code>expired</code>."],
  ]
)}

${heading("saldo", "account-balance", "2. Saldo, movimientos y cobro pendiente")}
${endpoint("GET", "https://www.clabe402.xyz/v1/account/balance")}
${metaStrip(["Auth: Bearer sk-refill-…", "Sin consumo de saldo"])}
<p>Devuelve el saldo en MXN, los últimos 8 movimientos inmutables del ledger, estadísticas de uso, cobro pendiente (si existe uno vigente) y el cursor de eventos.</p>
${code("Respuesta 200 OK (extracto ilustrativo)", balanceJson)}
<ul>
  <li><strong>Tipos de movimiento en <code>recent</code>:</strong> <code>TOPUP_CODI</code> (recarga), <code>USAGE_LLM</code> (consumo de inferencia y herramientas web), <code>ADJUSTMENT</code> y <code>ADMIN_ADJUST</code>.</li>
  <li><strong>Antes de crear un cobro nuevo:</strong> revisa si <code>pending_charge</code> ya trae un cobro <code>PENDING</code> con el monto y método que necesitas.</li>
  <li><strong>Modo de enrutamiento:</strong> <code>routing_mode</code> puede ser <code>manual</code> o <code>auto_saver</code> (cambiable con <code>POST /v1/account/routing</code>; ver <a href="#/modelos">Modelos</a>).</li>
</ul>

${heading("saldo", "account-usage-today", "3. Gasto de hoy por modelo")}
${endpoint("GET", "https://www.clabe402.xyz/v1/account/usage/today")}
${metaStrip(["Auth: Bearer sk-refill-…", "Límite: 60/min por cuenta", "Zona horaria: America/Mexico_City"])}
<p>Resume las solicitudes exitosas (<code>http_status = 200</code>) desde la medianoche en hora de la Ciudad de México, agrupadas por modelo.</p>
${code("Respuesta 200 OK (ejemplo ilustrativo)", usageTodayJson)}

${callout(
  "<strong>Nota sobre recuperación por correo:</strong> la ruta <code>POST /v1/account/email</code> todavía responde <code>501 email_not_available</code> y no está habilitada para guardar ni recuperar cuentas por correo. Conserva tu llave en un gestor seguro o usa vinculación de terminal.",
  "info"
)}

${heading("saldo", "errores-cuenta", "Errores y siguiente acción")}
<ul>
  <li><code>401 invalid_api_key</code>: revisa tu encabezado <code>Authorization: Bearer</code> o genera una sesión válida.</li>
  <li><code>429 rate_limit</code>: reduce la frecuencia de consulta; para cambios en tiempo real usa <a href="#/eventos"><code>GET /v1/events</code></a>.</li>
  <li><strong>Siguiente acción:</strong> si <code>can_topup</code> es <code>true</code> y necesitas saldo, crea un cobro en <a href="#/recargas">Recargas CoDi</a>.</li>
</ul>`;

export const charges = (): string => `
<h1>Recargas CoDi</h1>
${endpoint("POST", "https://www.clabe402.xyz/v1/charges/codi")}
${metaStrip(["Auth: Bearer sk-refill-…", "Efecto: crea cobro CoDi real", "Vigencia del cobro: 6 minutos"])}
<p class="lead">
  Crea un cobro CoDi (QR, Notificación Push o enlace) para acreditar créditos de cómputo en tu propia cuenta de Clabe402.
  Integrado con CoDi a través del API de Pey.
</p>

${callout(
  "<strong>Aviso importante antes de autorizar:</strong> cuando escaneas un QR o apruebas una notificación Push en tu app bancaria, autorizas una transferencia real en pesos mexicanos (MXN) para comprar créditos de cómputo de Clabe402 (no retirables en efectivo). Los ejemplos de esta página son inertes y no contienen QRs escaneables ni teléfonos reales.",
  "danger"
)}

${heading("recargas", "campos", "Campos del cuerpo (JSON estricto)")}
${table(
  ["Campo", "Tipo", "Reglas"],
  [
    ["<code>method</code>", "<code>\"qr\"</code> | <code>\"push\"</code> | <code>\"link\"</code>", "Obligatorio. <code>link</code> depende de que <code>PUBLIC_ORIGIN</code> esté configurado en el servidor (si no, responde <code>503 link_unavailable</code>)."],
    ["<code>amount_mxn</code>", "número: <code>10</code> | <code>20</code> | <code>50</code>", "Obligatorio. Montos ordinarios de recarga en pesos mexicanos."],
    ["<code>phone_mx</code>", "string (10 dígitos)", "Obligatorio <strong>solo</strong> cuando <code>method</code> es <code>\"push\"</code>. No lo envíes con <code>qr</code> ni <code>link</code> (falla con <code>400 invalid_charge</code>)."],
  ]
)}

${callout(
  "<strong>Recargas ordinarias frente al acceso promocional de un centavo:</strong> el acceso anticipado promocional de <code>$0.01 MXN</code> se tramita en la página de acceso, <code>/acceso</code> (<code>POST /v1/early-access/codi</code>) sujeto a cupo diario y es distinto a una recarga ordinaria. En <code>POST /v1/charges/codi</code>, <code>0.01</code> solo es aceptado si el entorno habilita explícitamente <code>allow_test_cent: true</code> en <code>GET /v1/public/config</code>.",
  "info"
)}

${heading("recargas", "ejemplos", "Ejemplos copiables")}
${tabs("charge-methods", [
  { label: "QR", body: code("cURL · method: qr", chargeQrCurl, { highlight: false }) },
  { label: "Push", body: code("cURL · method: push", chargePushCurl, { highlight: false }) },
  { label: "Enlace (link)", body: code("cURL · method: link", chargeLinkCurl, { highlight: false }) },
])}

${heading("recargas", "respuesta", "Respuesta (201 vs 202) y estados del cobro")}
${code("HTTP 201 Created (ejemplo ilustrativo)", chargeReply201)}
<ul>
  <li><strong>Reutilización idempotente:</strong> si ya existe un cobro vigente (<code>CREATING</code> o <code>PENDING</code>) para tu misma cuenta con el mismo método, monto y teléfono, el servidor devuelve ese mismo cobro en lugar de crear uno duplicado.</li>
  <li><strong><code>201 Created</code> vs <code>202 Accepted</code>:</strong> recibes <code>201</code> cuando el cobro ya está listo (<code>PENDING</code> o <code>PAID</code>). Si un cobro reutilizado sigue en <code>CREATING</code> después de esperar al proveedor (~9.5 s), recibes <code>202</code>; consulta después <code>GET /v1/account/balance</code>.</li>
  <li><strong>Estados:</strong> <code>CREATING</code> → <code>PENDING</code> → <code>PAID</code> (acreditado), <code>EXPIRED</code> (venció tras 6 min sin pago) o <code>FAILED</code> (falla al crear el cobro).</li>
  <li>Con <code>method: "link"</code>, la respuesta incluye tanto <code>payment_url</code> (<code>https://www.clabe402.xyz/pay/&lt;id&gt;</code>) como <code>qr_payload</code>. Con <code>push</code>, ambos son <code>null</code> porque el cobro llega directo a la app bancaria del teléfono.</li>
</ul>

${heading("recargas", "errores-recargas", "Errores y cómo recuperarte")}
<ul>
  <li><code>400 invalid_charge</code>: revisa monto permitido y que <code>phone_mx</code> (10 dígitos) solo se envíe con <code>push</code>.</li>
  <li><code>403 access_pending</code> o <code>access_not_granted</code>: tu acceso anticipado todavía no está concedido; completa tu activación primero.</li>
  <li><code>429 rate_limit</code>: límites por cuenta (12/min general; Push tiene tope adicional de 2 cada 6 min por cuenta y 2 cada 10 min por teléfono). Revisa <code>pending_charge</code> en <code>GET /v1/account/balance</code> antes de reintentar.</li>
  <li><code>502 pey_unavailable</code>: falla temporal al comunicarse con Pey. Espera unos segundos y vuelve a intentar.</li>
  <li><code>503 link_unavailable</code>: el servidor no tiene <code>PUBLIC_ORIGIN</code> configurado; usa <code>method: "qr"</code> o <code>"push"</code>.</li>
  <li><strong>Siguiente acción:</strong> confirma el abono escuchando <code>CHARGE_PAID</code> en <a href="#/eventos">Eventos SSE</a> o leyendo <a href="#/saldo">Saldo</a>.</li>
</ul>`;
