import aguila from "./aguila.txt?raw";

/* Content lives here as small HTML fragments. Everything is static: no page calls the gateway,
 * and examples use $REFILLMX_BASE_URL / $REFILLMX_API_KEY instead of real hosts or keys. */

export type Page = { slug: string; title: string; group: string; html: () => string };

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Light JSON/HTTP coloring on already-escaped text: keys, strings, numbers, literals, verbs. */
function highlight(text: string) {
  return esc(text.trim())
    .replace(/"((?:[^"\\\n])*)"(\s*:)?/g, (_m, body: string, colon?: string) =>
      colon ? `<span class="t-key">&quot;${body}&quot;</span>${colon}` : `<span class="t-str">&quot;${body}&quot;</span>`)
    .replace(/(:\s*)(-?\d+(?:\.\d+)?|null|true|false)(?=[,\s}\]]|$)/gm, '$1<span class="t-num">$2</span>')
    .replace(/^(POST|GET)( .*)$/gm, '<span class="t-verb">$1</span>$2')
    .replace(/^(\d{3} [A-Za-z ]+)$/gm, '<span class="t-status">$1</span>')
    .replace(/^(Authorization:.*)$/gm, '<span class="t-dim">$1</span>');
}

function pills(id: string, items: { label: string; body: string }[]) {
  return tabs(id, items).replace('class="tabs"', 'class="tabs pills"');
}

function code(label: string, text: string) {
  return `<figure class="code"><figcaption><span>${esc(label)}</span><button type="button" class="copy">copiar</button></figcaption><pre><code>${highlight(text)}</code></pre></figure>`;
}

function tabs(id: string, items: { label: string; body: string }[]) {
  const buttons = items.map((item, i) =>
    `<button type="button" role="tab" aria-selected="${i === 0}" data-tab="${id}-${i}">${esc(item.label)}</button>`).join("");
  const panels = items.map((item, i) =>
    `<div role="tabpanel" data-panel="${id}-${i}"${i === 0 ? "" : " hidden"}>${item.body}</div>`).join("");
  return `<div class="tabs" data-tabs="${id}"><div role="tablist">${buttons}</div>${panels}</div>`;
}

function endpoint(method: string, path: string) {
  return `<p class="endpoint"><span class="verb ${method.toLowerCase()}">${method}</span><code>${esc(path)}</code></p>`;
}

function next(slug: string, label: string) {
  return `<a class="next" href="#/${slug}">Siguiente: ${esc(label)} →</a>`;
}

const chatCurl = `
curl $REFILLMX_BASE_URL/chat/completions \\
  -H "Authorization: Bearer $REFILLMX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "qwen3.6-35b-a3b",
    "messages": [{ "role": "user", "content": "¿Qué es CoDi?" }]
  }'`;

const chatReply = `
HTTP/1.1 200 OK

{
  "object": "chat.completion",
  "model": "qwen3.6-35b-a3b",
  "choices": [{
    "index": 0,
    "message": { "role": "assistant", "content": "CoDi es el sistema de cobro digital de Banxico…" },
    "finish_reason": "stop"
  }],
  "usage": { "prompt_tokens": 14, "completion_tokens": 62 }
}`;

const reply402 = `
HTTP/1.1 402 Payment Required

{
  "error": {
    "message": "Recarga saldo en MXN y vuelve a enviar la solicitud.",
    "type": "insufficient_quota",
    "code": "payment_required",
    "param": null,
    "balance_mxn": "0.120000",
    "required_mxn": "0.350000",
    "charge": {
      "id": "4f1c…",
      "method": "qr",
      "amount_mxn": "20.000000",
      "status": "PENDING",
      "qr_payload": "…",
      "payment_url": null,
      "expires_at": "2026-12-12T18:30:00Z"
    }
  }
}`;

const heroRequest = `
POST $REFILLMX_BASE_URL/chat/completions
Authorization: Bearer sk-refill-…

{
  "model": "qwen3.6-35b-a3b",
  "messages": [
    { "role": "user", "content": "¿Qué es CoDi?" }
  ]
}`;

const heroOk = `
200 OK

{
  "choices": [{
    "message": {
      "role": "assistant",
      "content": "CoDi es el cobro digital de Banxico…"
    }
  }],
  "usage": { "prompt_tokens": 14, "completion_tokens": 62 }
}`;

const hero402 = `
402 Payment Required

{
  "error": {
    "code": "payment_required",
    "balance_mxn": "0.120000",
    "required_mxn": "0.350000",
    "charge": {
      "method": "qr",
      "amount_mxn": "20.000000",
      "qr_payload": "…"
    }
  }
}`;

function exchange(sent: string, receivedLabel: string, received: string) {
  return `<div class="ex"><p class="ex-label">Tú envías</p><pre>${highlight(sent)}</pre></div>
    <div class="ex"><p class="ex-label">${esc(receivedLabel)}</p><pre>${highlight(received)}</pre></div>`;
}

const home = () => `
<section class="hero">
  <div class="hero-copy">
    <h1>IA que pagas con CoDi, en pesos y sin tarjeta.</h1>
    <p class="lead">Recarga con CoDi, pon una URL base y una llave en cualquier app compatible con OpenAI y pregunta.
    Cuando se acaba el saldo, la API responde <code>402</code> con un cobro CoDi listo para pagar.</p>
    <div class="cta">
      <a class="btn primary" href="#/inicio-rapido">Obtener una llave</a>
      <a class="btn" href="#/chat">Explorar la referencia de la API</a>
    </div>
  </div>
  <div class="hero-card">
    ${pills("hero", [
      { label: "Con saldo", body: exchange(heroRequest, "Tú recibes", heroOk) },
      { label: "Sin saldo (402)", body: exchange(heroRequest, "Tú recibes, cuando no alcanza", hero402) },
    ])}
  </div>
</section>

<section class="band">
  <pre class="ascii" aria-label="Logo de RefillMX: águila con serpiente">${esc(aguila.replace(/\n+$/, ""))}</pre>
  <div class="band-copy">
    <h2>Configúralo en tres pasos</h2>
    <ol class="steps">
      <li><span class="n">01</span><div><h3>Recarga o canjea</h3><p>Abre Kubo, la app de barra de menú, y paga un QR CoDi de $10, $20 o $50 MXN desde tu banco. Si te regalaron un código, canjéalo.</p></div></li>
      <li><span class="n">02</span><div><h3>Pon la URL base y tu llave</h3><p>Kimi Code, opencode, Continue, Cursor, Cline o tu propio código: cualquier cliente de OpenAI Chat Completions.</p></div></li>
      <li><span class="n">03</span><div><h3>Pregunta</h3><p>Cada respuesta descuenta su costo exacto en MXN. Si no alcanza, recibes un <code>402</code> con el QR para recargar y reintentar.</p></div></li>
    </ol>
  </div>
</section>

<section class="cards">
  <a href="#/conectar"><h3>Conectar tu app →</h3><p>Configuración para Kimi Code, opencode, Continue y más.</p></a>
  <a href="#/pagos-402"><h3>Pagos con CoDi y 402 →</h3><p>Qué pasa cuando no hay saldo y cómo reintentar.</p></a>
  <a href="#/autenticacion"><h3>Autenticación →</h3><p>Llaves <code>sk-refill-…</code> y cómo cuidarlas.</p></a>
  <a href="#/errores"><h3>Errores →</h3><p>Formato compatible con OpenAI y todos los códigos.</p></a>
</section>

<footer class="foot">
  <div><p class="group">Primeros pasos</p><a href="#/inicio-rapido">Inicio rápido</a><a href="#/conectar">Conectar tu app</a></div>
  <div><p class="group">Referencia</p><a href="#/chat">Chat completions</a><a href="#/errores">Errores</a></div>
  <div><p class="group">RefillMX</p><a href="#/cambios">Registro de cambios</a></div>
</footer>`;

const quickstart = () => `
<h1>Inicio rápido</h1>
<p class="lead">De cero a tu primera respuesta en unos minutos. Necesitas una cuenta de banco con CoDi activado
(casi todas las apps bancarias en México lo tienen) o un código de regalo.</p>

<h2>1. Consigue una llave</h2>
<p>Abre <strong>Kubo</strong>. La primera vez crea tu cuenta y una llave <code>sk-refill-…</code> que guarda en tu equipo.
También puedes canjear un código de regalo en la terminal web; la llave aparece al canjear.</p>
<div class="note">La llave solo se muestra una vez. Guárdala como variable de entorno, nunca en tu repositorio.</div>

<h2>2. Recarga saldo</h2>
<p>En Kubo elige $10, $20 o $50 MXN y escanea el QR con la app de tu banco, o recibe la notificación Push en tu celular.
El saldo aparece en cuanto el banco confirma el pago.</p>

<h2>3. Configura tu entorno</h2>
${code("Terminal", `
export REFILLMX_BASE_URL="https://<tu-gateway>/v1"
export REFILLMX_API_KEY="sk-refill-…"`)}
<p>Kubo te muestra la URL base exacta en la pestaña <strong>Conectar</strong>.</p>

<h2>4. Pregunta</h2>
${tabs("qs", [
  { label: "curl", body: code("curl", chatCurl) },
  { label: "Python", body: code("Python (openai)", `
from openai import OpenAI
import os

client = OpenAI(base_url=os.environ["REFILLMX_BASE_URL"], api_key=os.environ["REFILLMX_API_KEY"])
r = client.chat.completions.create(
    model="qwen3.6-35b-a3b",
    messages=[{"role": "user", "content": "¿Qué es CoDi?"}],
)
print(r.choices[0].message.content)`) },
  { label: "Node", body: code("Node (openai)", `
import OpenAI from "openai";

const client = new OpenAI({ baseURL: process.env.REFILLMX_BASE_URL, apiKey: process.env.REFILLMX_API_KEY });
const r = await client.chat.completions.create({
  model: "qwen3.6-35b-a3b",
  messages: [{ role: "user", content: "¿Qué es CoDi?" }],
});
console.log(r.choices[0].message.content);`) },
])}
<p>Si recibes <code>402</code>, paga el QR que viene en la respuesta (o el que muestra Kubo) y vuelve a enviar la misma solicitud.</p>
${next("conectar", "Conectar tu app")}`;

const connect = () => `
<h1>Conectar tu app</h1>
<p class="lead">RefillMX habla <strong>OpenAI Chat Completions</strong>. Cualquier herramienta que permita cambiar la URL base funciona.
La pestaña <strong>Conectar</strong> de Kubo escribe la configuración por ti.</p>
<table>
  <thead><tr><th>App</th><th>Dónde se configura</th><th>Estado</th></tr></thead>
  <tbody>
    <tr><td>Kimi Code</td><td><code>~/.kimi-code/config.toml</code>, proveedor <code>openai</code></td><td><span class="pill ok">probado</span></td></tr>
    <tr><td>opencode</td><td><code>opencode.json</code> con <code>@ai-sdk/openai-compatible</code></td><td><span class="pill ok">probado</span></td></tr>
    <tr><td>Continue</td><td><code>~/.continue/config.yaml</code></td><td><span class="pill ok">probado</span></td></tr>
    <tr><td>Cursor</td><td>Override OpenAI Base URL</td><td><span class="pill">documentado</span></td></tr>
    <tr><td>Cline</td><td>Proveedor «OpenAI Compatible»</td><td><span class="pill">documentado</span></td></tr>
    <tr><td>Zed</td><td><code>openai_compatible</code> en settings</td><td><span class="pill">documentado</span></td></tr>
    <tr><td>Codex CLI</td><td>Requiere Responses API</td><td><span class="pill no">aún no</span></td></tr>
    <tr><td>Claude Code</td><td>Requiere <code>/v1/messages</code></td><td><span class="pill no">aún no</span></td></tr>
  </tbody>
</table>
<h2>Ejemplo: Kimi Code</h2>
${code("~/.kimi-code/config.toml", `
[providers.refillmx]
type = "openai"
base_url = "https://<tu-gateway>/v1"
api_key = "sk-refill-…"

[models."refillmx/qwen3.6-35b-a3b"]
provider = "refillmx"
model = "qwen3.6-35b-a3b"
max_context_size = 16384
capabilities = ["tool_use"]`)}
<div class="note">Pon el máximo de tokens de salida igual o menor al que anuncia <a href="#/modelos"><code>GET /v1/models</code></a>
en <code>max_output_tokens</code>. Si pides más, la API responde <code>400</code>.</div>
<p class="todo">Pendiente: guías paso a paso por app, con capturas.</p>
${next("autenticacion", "Autenticación")}`;

const auth = () => `
<h1>Autenticación</h1>
<p class="lead">Cada solicitud a un endpoint de cuenta lleva tu llave en el encabezado <code>Authorization</code>.</p>
${code("Encabezado", "Authorization: Bearer sk-refill-…")}
<ul>
  <li>Las llaves empiezan con <code>sk-refill-</code> y se ligan a una cuenta con saldo en MXN.</li>
  <li>Una llave inválida o revocada responde <code>401 invalid_api_key</code>.</li>
  <li>Kubo guarda la llave en tu equipo; no la pegues en código que subas a un repositorio.</li>
  <li>Si se filtra, revócala y crea otra. El saldo se queda en la cuenta.</li>
</ul>
<h2>Endpoints públicos</h2>
<p><code>GET /v1/models</code> no necesita llave: sirve para que las apps descubran modelos, precios y límites.</p>
${next("chat", "Chat completions")}`;

const chat = () => `
<h1>Chat completions</h1>
${endpoint("POST", "/v1/chat/completions")}
<p class="lead">Genera una respuesta. Mismo formato que OpenAI, incluido <code>stream: true</code> con eventos SSE.</p>
<h2>Cuerpo</h2>
<table>
  <thead><tr><th>Campo</th><th>Tipo</th><th>Descripción</th></tr></thead>
  <tbody>
    <tr><td><code>model</code></td><td>string</td><td>Un id de <a href="#/modelos"><code>/v1/models</code></a>.</td></tr>
    <tr><td><code>messages</code></td><td>array</td><td>Conversación con roles <code>system</code>, <code>user</code>, <code>assistant</code> y <code>tool</code>.</td></tr>
    <tr><td><code>max_tokens</code></td><td>integer</td><td>Opcional. Tope de salida; no puede pasar de <code>max_output_tokens</code>.</td></tr>
    <tr><td><code>stream</code></td><td>boolean</td><td>Opcional. Envía la respuesta por partes.</td></tr>
    <tr><td><code>tools</code></td><td>array</td><td>Opcional. Llamadas a funciones, como en OpenAI.</td></tr>
  </tbody>
</table>
<h2>Encabezados opcionales</h2>
<p><code>X-RefillMX-Session</code>: un UUID para agrupar solicitudes de una misma conversación en Kubo.</p>
<h2>Cómo se cobra</h2>
<p>Antes de llamar al modelo se aparta una estimación del costo. Al terminar se cobra lo que realmente se usó
(tokens de entrada y salida, en MXN) y se libera el resto. Si la estimación no cabe en tu saldo, la respuesta es <a href="#/pagos-402"><code>402</code></a>.</p>
${tabs("chat", [
  { label: "Solicitud", body: code("curl", chatCurl) },
  { label: "Respuesta", body: code("200", chatReply) },
])}
${next("modelos", "Modelos")}`;

const models = () => `
<h1>Modelos</h1>
${endpoint("GET", "/v1/models")}
<p class="lead">Lista los modelos disponibles, su precio por millón de tokens en MXN y la salida máxima.</p>
${code("Respuesta", `
{
  "object": "list",
  "data": [{
    "id": "qwen3.6-35b-a3b",
    "object": "model",
    "owned_by": "refillmx",
    "label": "Qwen 3.6 35B A3B (Apache 2.0)",
    "pricing_mxn_per_million": { "input": "…", "output": "…" },
    "max_output_tokens": 2048
  }]
}`)}
<p class="todo">Pendiente: tabla de precios vigente y modo de ahorro automático (<code>POST /v1/account/routing</code>).</p>
${next("saldo", "Saldo")}`;

const balance = () => `
<h1>Saldo</h1>
${endpoint("GET", "/v1/account/balance")}
<p class="lead">Devuelve tu saldo, el umbral de saldo bajo, movimientos recientes y el cobro pendiente, si hay uno.</p>
${code("Respuesta (resumida)", `
{
  "handle": "tu-usuario",
  "balance_mxn": "18.420000",
  "low_balance_threshold_mxn": "2.000000",
  "recent": [
    { "type": "TOPUP_CODI", "amount_mxn": "20.000000", "balance_after_mxn": "20.000000", "created_at": "…" },
    { "type": "USAGE_LLM", "amount_mxn": "-1.580000", "balance_after_mxn": "18.420000", "created_at": "…" }
  ],
  "pending_charge": null,
  "event_cursor": "42"
}`)}
<p>Los montos son cadenas con seis decimales para no perder centavos.</p>
${next("recargas", "Recargas CoDi")}`;

const charges = () => `
<h1>Recargas CoDi</h1>
${endpoint("POST", "/v1/charges/codi")}
<p class="lead">Crea un cobro para recargar tu propia cuenta. Kubo lo hace por ti; este endpoint es para integraciones propias.</p>
<table>
  <thead><tr><th>Campo</th><th>Tipo</th><th>Descripción</th></tr></thead>
  <tbody>
    <tr><td><code>method</code></td><td><code>"qr"</code> | <code>"push"</code> | <code>"link"</code></td><td>QR para escanear, notificación Push al celular o enlace de pago.</td></tr>
    <tr><td><code>amount_mxn</code></td><td>10 | 20 | 50</td><td>Monto de la recarga.</td></tr>
    <tr><td><code>phone_mx</code></td><td>string</td><td>10 dígitos. Solo con <code>push</code>.</td></tr>
  </tbody>
</table>
${code("Solicitud", `
curl $REFILLMX_BASE_URL/charges/codi \\
  -H "Authorization: Bearer $REFILLMX_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "method": "qr", "amount_mxn": 20 }'`)}
<p>El cobro pasa por <code>PENDING</code> → <code>PAID</code> (o <code>EXPIRED</code> / <code>FAILED</code>). Escucha
<a href="#/eventos"><code>CHARGE_PAID</code></a> para saber cuándo llega el saldo.</p>
${next("eventos", "Eventos")}`;

const events = () => `
<h1>Eventos</h1>
${endpoint("GET", "/v1/events")}
<p class="lead">Flujo SSE con lo que pasa en tu cuenta. Así se entera Kubo de pagos y respuestas sin preguntar a cada rato.</p>
<table>
  <thead><tr><th>Evento</th><th>Cuándo</th></tr></thead>
  <tbody>
    <tr><td><code>WORKING</code></td><td>Una solicitud empezó y apartó saldo.</td></tr>
    <tr><td><code>THREAD_DONE</code></td><td>Terminó; incluye costo y tokens.</td></tr>
    <tr><td><code>THREAD_FAILED</code></td><td>Falló; el saldo apartado se libera.</td></tr>
    <tr><td><code>BALANCE_LOW</code></td><td>El saldo bajó del umbral.</td></tr>
    <tr><td><code>PAYMENT_REQUIRED_402</code></td><td>Una solicitud se rechazó por saldo; trae el cobro sugerido.</td></tr>
    <tr><td><code>CHARGE_PAID</code></td><td>El banco confirmó una recarga.</td></tr>
    <tr><td><code>GIFT_RECEIVED</code></td><td>Alguien te regaló saldo.</td></tr>
  </tbody>
</table>
<p>Reanuda con el encabezado <code>Last-Event-ID</code> o el parámetro <code>?cursor=</code>.</p>
${next("pagos-402", "Pagos con CoDi y 402")}`;

const pay402 = () => `
<h1>Pagos con CoDi y 402</h1>
<p class="lead">RefillMX usa el código HTTP <code>402 Payment Required</code> para lo que fue pensado: pedir un pago
y dejar que el cliente reintente.</p>
<ol class="flow">
  <li>Tu app envía una solicitud y el costo estimado no cabe en tu saldo.</li>
  <li>La API responde <code>402</code> con <code>balance_mxn</code>, <code>required_mxn</code> y un objeto <code>charge</code> con el QR CoDi.</li>
  <li>Kubo muestra ese QR al mismo tiempo (evento <code>PAYMENT_REQUIRED_402</code>).</li>
  <li>Pagas desde la app de tu banco. Llega <code>CHARGE_PAID</code> y el saldo se actualiza.</li>
  <li>Vuelves a enviar la solicitud. Hoy ninguna app de código reintenta sola; el reintento es manual.</li>
</ol>
${code("402", reply402)}
<p>El campo <code>type</code> es <code>insufficient_quota</code>, igual que OpenAI, así que las apps lo muestran como un error de saldo sin romperse.</p>
${next("errores", "Errores")}`;

const errors = () => `
<h1>Errores</h1>
<p class="lead">Todos los errores siguen el formato de OpenAI: un objeto <code>error</code> con <code>message</code>
(en español), <code>type</code>, <code>code</code> y <code>param</code>.</p>
${code("Formato", `
{ "error": { "message": "Proporciona una clave válida de RefillMX.", "type": "invalid_request_error", "code": "invalid_api_key", "param": null } }`)}
<table>
  <thead><tr><th>HTTP</th><th>code</th><th>Qué hacer</th></tr></thead>
  <tbody>
    <tr><td>400</td><td><code>invalid_request</code></td><td>Revisa el cuerpo; <code>fields</code> dice qué campos fallaron.</td></tr>
    <tr><td>400</td><td><code>invalid_session</code></td><td><code>X-RefillMX-Session</code> debe ser un UUID.</td></tr>
    <tr><td>401</td><td><code>invalid_api_key</code></td><td>Revisa o reemplaza tu llave.</td></tr>
    <tr><td>402</td><td><code>payment_required</code></td><td>Paga el cobro de la respuesta y reintenta. <a href="#/pagos-402">Más</a>.</td></tr>
    <tr><td>404</td><td><code>model_not_found</code></td><td>Usa un id de <code>/v1/models</code>.</td></tr>
    <tr><td>413</td><td><code>payload_too_large</code></td><td>La solicitud es demasiado grande; recorta el contexto.</td></tr>
    <tr><td>429</td><td><code>rate_limit</code></td><td>Espera un momento y reintenta.</td></tr>
    <tr><td>502</td><td><code>upstream_error</code> · <code>pey_unavailable</code></td><td>Falla temporal del modelo o del cobro. Reintenta.</td></tr>
    <tr><td>503</td><td><code>gpu_warming_up</code></td><td>El modelo está arrancando. Reintenta en unos segundos.</td></tr>
  </tbody>
</table>
${next("cambios", "Registro de cambios")}`;

const changelog = () => `
<h1>Registro de cambios</h1>
<div class="log">
  <article><time>Dic 2026</time><div><h3>Logo nuevo</h3><p>Águila con serpiente en la barra de menú, la app y la web.</p></div></article>
  <article><time>Dic 2026</time><div><h3>Conectar apps de código</h3><p>Pestaña Conectar en Kubo e instalador de una línea para Kimi Code, opencode y Continue.</p></div></article>
  <article><time>Dic 2026</time><div><h3>Regalar saldo</h3><p>Envía saldo a otra persona como un boleto dorado.</p></div></article>
  <article><time>Dic 2026</time><div><h3>Primer lanzamiento</h3><p>Gateway compatible con OpenAI, saldo en MXN y recargas con CoDi.</p></div></article>
</div>`;

export const pages: Page[] = [
  { slug: "", title: "Inicio", group: "Introducción", html: home },
  { slug: "inicio-rapido", title: "Inicio rápido", group: "Primeros pasos", html: quickstart },
  { slug: "conectar", title: "Conectar tu app", group: "Primeros pasos", html: connect },
  { slug: "pagos-402", title: "Pagos con CoDi y 402", group: "Conceptos", html: pay402 },
  { slug: "autenticacion", title: "Autenticación", group: "Referencia", html: auth },
  { slug: "chat", title: "Chat completions", group: "Referencia", html: chat },
  { slug: "modelos", title: "Modelos", group: "Referencia", html: models },
  { slug: "saldo", title: "Saldo", group: "Referencia", html: balance },
  { slug: "recargas", title: "Recargas CoDi", group: "Referencia", html: charges },
  { slug: "eventos", title: "Eventos", group: "Referencia", html: events },
  { slug: "errores", title: "Errores", group: "Referencia", html: errors },
  { slug: "cambios", title: "Registro de cambios", group: "Más", html: changelog },
];
