import { callout, code, endpoint, esc, heading, metaStrip, table } from "../components";

const eventsCurl = `# Nota: EventSource del navegador no permite enviar Authorization: Bearer.
# Usa curl -N, fetch() con ReadableStream o un cliente SSE con encabezados.
curl -sS -N "https://www.clabe402.xyz/v1/events?cursor=42" \\
  -H "Authorization: Bearer $CLABE402_API_KEY"

# Alternativa equivalente reanudando con Last-Event-ID (tiene prioridad sobre ?cursor=):
curl -sS -N "https://www.clabe402.xyz/v1/events" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Last-Event-ID: 42"`;

const eventsSample = `: connected

event: WORKING
id: 43
data: {"type":"WORKING","request_id":"00000000-0000-4000-8000-000000000043","model":"gemma-4-26b","reserved_mxn":"0.100000"}

event: THREAD_DONE
id: 44
data: {"type":"THREAD_DONE","request_id":"00000000-0000-4000-8000-000000000043","balance_mxn":"19.874000","cost_mxn":"0.002206","model":"gemma-4-26b","prompt_tokens":120,"completion_tokens":48}

: heartbeat`;

const notifyCurl = `curl -sS -X POST "https://www.clabe402.xyz/v1/threads/notify" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "session_id": "00000000-0000-4000-8000-000000000099",
    "title": "Revisión de pruebas terminada"
  }'`;

const notifyReply = `{
  "ok": true,
  "cost_mxn": "0.014500"
}`;

const errorEnvelopeOpenAi = `{
  "error": {
    "message": "Proporciona una clave válida de Clabe402.",
    "type": "invalid_request_error",
    "code": "invalid_api_key",
    "param": null
  }
}`;

export const eventsPage = (): string => `
<h1>Kubo y eventos SSE</h1>
<p class="lead">
  Distingue los dos streams SSE de Clabe402: el streaming de <strong>tokens</strong> dentro de cada solicitud de inferencia,
  y el stream autenticado de <strong>eventos de cuenta</strong> (<code>GET /v1/events</code>) que alimenta a Kubo y tus integraciones.
</p>

${heading("eventos", "stream-eventos", "1. Stream de eventos de cuenta")}
${endpoint("GET", "https://www.clabe402.xyz/v1/events")}
${metaStrip(["Auth: Bearer sk-refill-…", "Content-Type: text/event-stream", "Heartbeat: cada 25 s", "Sin consumo de saldo"])}
<p>
  Usa un cliente que permita enviar el encabezado <code>Authorization: Bearer</code> (por ejemplo <code>curl -N</code>, <code>fetch</code> en Node/navegador o Tauri).
  El <code>EventSource</code> nativo del navegador no permite encabezados personalizados.
</p>
<ul>
  <li><strong>Cursor y reanudación:</strong> lee <code>event_cursor</code> en <a href="#/saldo"><code>GET /v1/account/balance</code></a> y envíalo en <code>Last-Event-ID</code> (tiene prioridad) o en el parámetro <code>?cursor=</code>. Debe ser un entero no negativo (hasta int64); un cursor inválido devuelve <code>400 invalid_cursor</code>.</li>
  <li><strong>Latido (heartbeat):</strong> al conectar recibes <code>: connected</code> y luego comentarios <code>: heartbeat</code> cada 25 segundos para mantener viva la conexión.</li>
</ul>
${code("cURL · suscripción SSE con cursor", eventsCurl, { highlight: false })}
${code("Ejemplo de flujo SSE (datos ficticios)", eventsSample, { highlight: false })}

${heading("eventos", "catalogo-eventos", "2. Esquema de eventos compartidos")}
${table(
  ["Evento", "Cuándo se emite", "Campos principales"],
  [
    ["<code>WORKING</code>", "Una solicitud apartó saldo y empezó a ejecutarse.", "<code>request_id</code>, <code>model</code>, <code>reserved_mxn</code>."],
    ["<code>THREAD_DONE</code>", "Una solicitud terminó o se llamó a <code>/v1/threads/notify</code>.", "<code>balance_mxn</code>, <code>cost_mxn</code>, <code>request_id</code> o <code>title</code>, <code>model</code>, tokens."],
    ["<code>THREAD_FAILED</code>", "Una solicitud falló antes de entregar salida y la reserva se liberó.", "<code>request_id</code>, <code>balance_mxn</code>."],
    ["<code>BALANCE_LOW</code>", "Tras liquidar un uso, el saldo cayó debajo de <code>low_balance_threshold_mxn</code>.", "<code>balance_mxn</code>."],
    ["<code>PAYMENT_REQUIRED_402</code>", "Una solicitud fue rechazada por saldo insuficiente.", "<code>balance_mxn</code>, <code>charge</code> (objeto o <code>null</code>)."],
    ["<code>CHARGE_PAID</code>", "El webhook firmado de Pey confirmó una recarga CoDi.", "<code>charge_id</code>, <code>amount_mxn</code>, <code>balance_mxn</code>, <code>codi</code>."],
    ["<code>GIFT_RECEIVED</code>", "Se acreditó un fondeo de créditos de cómputo a tu cuenta.", "<code>charge_id</code>, <code>amount_mxn</code>, <code>balance_mxn</code>, <code>supporter_name</code>, <code>supporter_note</code>."],
  ]
)}

${heading("eventos", "kubo", "3. Kubo y estados del companion")}
<p>
  Kubo escucha <code>GET /v1/events</code> y mantiene seis estados excluyentes:
  <code>IDLE</code> (listo), <code>WORKING</code> (en ejecución), <code>THREAD_DONE</code> (terminado),
  <code>LOW_BALANCE</code> (saldo bajo), <code>PAYMENT_PENDING_402</code> (en pausa esperando recarga) y <code>RECHARGED</code> (acreditado).
</p>
<p>
  También existe el flujo de compra prepagada de créditos para un <code>@handle</code> (<code>/fund/:handle</code> y <code>POST /v1/charges/codi/fund</code>, montos de $10, $20 o $50 MXN en créditos de cómputo no retirables en efectivo).
  El acceso público a la página <code>/fund/:handle</code> depende de la configuración de invitación activa en el entorno.
</p>

${heading("eventos", "threads-notify", "4. Notificar hilo terminado con costo por sesión")}
${endpoint("POST", "https://www.clabe402.xyz/v1/threads/notify")}
${metaStrip(["Auth: Bearer sk-refill-…", "Límite: 60/min por cuenta", "Sin consumo de saldo"])}
<p>
  Útil al final de un script o tarea larga en tu editor para que Kubo anuncie que el hilo terminó y muestre el costo acumulado en MXN.
  Si envías <code>session_id</code> (el mismo UUID usado en <code>X-RefillMX-Session</code>) o <code>started_at</code> (ISO-8601 con zona horaria), suma todas las llamadas <code>200 OK</code> de esa ventana; si los omites, toma la última solicitud exitosa de los últimos 30 minutos.
</p>
${code("cURL · notificar fin de hilo", notifyCurl, { highlight: false })}
${code("Respuesta 200 OK (ejemplo ilustrativo)", notifyReply)}

${heading("eventos", "recuperacion-sse", "Recuperación ante desconexión")}
<ul>
  <li>Guarda el último <code>id</code> recibido y reconecta con espera progresiva enviando <code>Last-Event-ID</code> para no perder eventos entre cortes.</li>
  <li><code>400 invalid_cursor</code>: envía solo dígitos en <code>cursor</code> o <code>Last-Event-ID</code>.</li>
  <li><code>400 invalid_thread</code> en <code>/v1/threads/notify</code>: revisa que <code>session_id</code> sea UUID, <code>started_at</code> incluya zona horaria y <code>title</code> tenga entre 1 y 100 caracteres.</li>
</ul>`;

export const errorsPage = (): string => `
<h1>Errores y solución de problemas</h1>
<p class="lead">
  En Chat Completions, Responses y rutas de cuenta los errores usan el formato de OpenAI (<code>error.message</code>, <code>error.type</code>, <code>error.code</code>, <code>error.param</code>).
  En <code>POST /v1/messages</code> los errores de ruta se adaptan al formato Anthropic (<code>type: "error"</code>).
</p>

${code("Formato estándar del gateway (ejemplo ilustrativo)", errorEnvelopeOpenAi)}

${heading("errores", "tabla", "Catálogo por síntoma, HTTP y código")}
${table(
  ["Síntoma", "HTTP", "Código (<code>code</code>)", "Matiz por interfaz", "Qué hacer"],
  [
    ["Cuerpo inválido, ambos límites de tokens o campo extra", "<code>400</code>", "<code>invalid_request</code> · <code>invalid_charge</code> · <code>invalid_cursor</code> · <code>invalid_thread</code>", "<code>invalid_request_error</code> en todas.", "Revisa <code>error.fields</code>. En Chat Completions envía solo <code>max_tokens</code> o <code>max_completion_tokens</code>."],
    ["Encabezado de sesión mal formado", "<code>400</code>", "<code>invalid_session</code>", "<code>invalid_request_error</code>.", "Envía un UUID válido en <code>X-RefillMX-Session</code> o quita el encabezado."],
    ["Imagen en modelo solo texto o prompt demasiado largo", "<code>400</code>", "<code>model_text_only</code> · <code>context_length_exceeded</code>", "<code>invalid_request_error</code>.", "Quita las imágenes o cambia a un modelo con visión; recorta el historial para ajustar al contexto."],
    ["Sin acceso en entorno con invitación", "<code>401</code>", "<code>invite_required</code>", "Gate previo a la ruta.", "Envía <code>Authorization: Bearer $CLABE402_API_KEY</code> o activa tu acceso en <code>www.clabe402.xyz</code>."],
    ["Llave ausente, incorrecta, revocada o cuenta pausada", "<code>401</code>", "<code>invalid_api_key</code>", "Middleware de autenticación previo a la ruta.", "Verifica tu llave en <strong>Configurar en otra app</strong> o vuelve a vincular con <code>npx clabe402 login</code>."],
    ["Saldo insuficiente antes de llamar al modelo", "<code>402</code>", "<code>payment_required</code>", "<code>insufficient_quota</code> en Chat/Responses; <code>billing_error</code> en Messages. Responses y Messages pueden sugerir <code>payment_url</code>.", "Paga el cobro sugerido (o crea uno en <code>/v1/charges/codi</code> si <code>charge</code> es <code>null</code>), confirma acreditación y reintenta una sola vez."],
    ["Acceso anticipado pendiente, no concedido o vencido", "<code>403</code>", "<code>access_pending</code> · <code>access_not_granted</code> · <code>trial_expired</code>", "<code>permission_error</code> en Messages.", "Consulta <code>GET /v1/account/access</code>. Si está vencido y <code>can_topup</code> es <code>true</code>, recarga con CoDi."],
    ["Modelo no encontrado en el catálogo", "<code>404</code>", "<code>model_not_found</code>", "Aplica en Chat Completions y Responses. En Messages, un id desconocido se mapea al modelo principal.", "Consulta <code>GET /v1/models</code> y usa un <code>id</code> exacto."],
    ["Solicitud demasiado grande", "<code>413</code>", "<code>payload_too_large</code>", "Límite: 3 MiB en inferencia, 384 KiB en el resto.", "Reduce archivos, imágenes base64 o mensajes acumulados."],
    ["Demasiadas solicitudes o concurrencia al límite", "<code>429</code>", "<code>rate_limit</code> · <code>trial_busy</code> · <code>gpu_busy</code>", "En Messages, <code>gpu_busy</code> añade <code>retry-after: 10</code> y <code>x-should-retry: true</code>.", "Espera unos segundos y reintenta con backoff; en <code>trial_busy</code> espera a que termine el turno en curso."],
    ["Falla temporal del proveedor de inferencia o de Pey", "<code>502</code>", "<code>upstream_error</code> · <code>pey_unavailable</code>", "<code>api_error</code> en Messages.", "La reserva se libera si no hubo salida. Reintenta en unos segundos."],
    ["GPU pausada para acceso de prueba", "<code>503</code>", "<code>gpu_paused</code>", "<code>api_error</code> en Messages.", "El modelo principal no despierta con acceso de prueba sin saldo pagado; usa un modelo disponible o recarga."],
    ["GPU arrancando bajo demanda", "<code>503</code> / <code>529</code>", "<code>gpu_warming_up</code>", "<code>503 server_error</code> en Chat/Responses; <strong><code>529 overloaded_error</code></strong> (<code>retry-after: 20</code>) en Messages.", "Espera a que el modelo termine de cargar (puedes consultar <code>GET /v1/gpu/status</code> o <code>npx clabe402 doctor</code>) y reintenta."],
    ["Proveedor gestionado no disponible o enlace sin configurar", "<code>503</code>", "<code>upstream_unavailable</code> · <code>link_unavailable</code>", "<code>api_error</code> en Messages.", "En <code>link_unavailable</code> usa <code>method: \"qr\"</code> o <code>\"push\"</code>. En <code>upstream_unavailable</code> reintenta más tarde."],
  ]
)}

${callout(
  "<strong>Fallas a mitad de un stream SSE:</strong> en Chat Completions llega un evento <code>data: {\"error\":…}</code> seguido de <code>data: [DONE]</code>; en Responses llega <code>event: response.failed</code>; en Messages llega <code>event: error</code>. Consulta tu saldo antes de reenviar si ya recibiste texto parcial.",
  "info"
)}`;

export const changelogPage = (): string => `
<h1>Registro de cambios</h1>
<p class="lead">
  Hitos verificados en el código y pruebas del repositorio de Clabe402. No incluye funcionalidades planeadas ni pendientes de publicación.
</p>

<div class="log">
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>GPU en Google Cloud Run</h3>
      <p>Gemma 4 26B (NVFP4) corre con vLLM en Cloud Run sobre media NVIDIA RTX PRO 6000 Blackwell, escala a cero y el gateway limita a 5 las personas activas. Detalle en <a href="#/infraestructura">Infraestructura</a>.</p>
    </div>
  </article>
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>Sin sustitución silenciosa de modelo</h3>
      <p>Cuando un modelo solicitado explícitamente (o visible en el chat) falla o está arrancando, el gateway devuelve el error correspondiente en lugar de redirigirlo en silencio a otro proveedor.</p>
    </div>
  </article>
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>Modo exploración en el chat web</h3>
      <p>Se habilitó <code>GET /v1/public/chat-models</code> y el acceso público de lectura a <code>/chat/</code> con guardado local de borrador y activación al intentar enviar.</p>
    </div>
  </article>
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>CLI universal (<code>clabe402</code>) y vinculación <code>/vincular</code></h3>
      <p>Se agregó el paquete CLI <code>clabe402</code> (v0.1.0) con soporte para Codex, Claude Code, OpenCode y Grok Build, vinculación por código en <code>/vincular</code> con llave independiente por terminal y revocación selectiva en <code>logout</code>.</p>
    </div>
  </article>
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>Interfaces Responses y Messages</h3>
      <p>El gateway incorporó <code>POST /v1/responses</code> (subconjunto compatible con Codex), <code>POST /v1/messages</code> (compatible con Claude Code, con adaptación de errores 402 y 529) y <code>POST /v1/messages/count_tokens</code>.</p>
    </div>
  </article>
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>Herramientas del servidor y streams reanudables</h3>
      <p>Se integraron herramientas de búsqueda web con caché y dedup por turno, liquidación atómica en el ledger y cancelación explícita de streams reanudables.</p>
    </div>
  </article>
  <article>
    <time>Dic 2026</time>
    <div>
      <h3>Identidad Clabe402 y base del gateway</h3>
      <p>Gateway compatible con OpenAI Chat Completions, libro mayor inmutable en MXN, flujo HTTP 402, recargas CoDi vía Pey (QR, Push y enlace), eventos SSE con cursor y companion Kubo.</p>
    </div>
  </article>
</div>`;

export const notFoundPage = (unknownHash: string): string => `
<div class="not-found">
  <h1>Ruta no encontrada</h1>
  <p class="lead">
    No existe una página para <code>#${esc(unknownHash)}</code> en esta documentación.
  </p>
  <p>Puedes usar el filtro del menú lateral para buscar por título, ruta (<code>/v1/…</code>) o código HTTP, o ir directo a una guía:</p>
  <div class="cta">
    <a class="btn primary" href="#/">Ir a la portada</a>
    <a class="btn" href="#/inicio-rapido">Inicio rápido</a>
    <a class="btn" href="#/cli">CLI universal</a>
    <a class="btn" href="#/errores">Errores</a>
  </div>
</div>`;
