import { badge, callout, code, heading, table, tabs } from "../components";

const firstCurlCatalog = `export OPENAI_BASE_URL="https://www.clabe402.xyz/v1"
export CLABE402_API_KEY="sk-refill-tu-llave-aqui"

# Paso 1: consulta el catálogo sin consumir saldo
curl -sS "$OPENAI_BASE_URL/models" \\
  -H "Authorization: Bearer $CLABE402_API_KEY"`;

const firstCurlChat = `# Paso 2: elige un id del catálogo y expórtalo
export CLABE402_MODEL="gemma-4-26b"

# Requiere jq. Consume saldo en MXN si la solicitud se acepta.
jq -n --arg model "\${CLABE402_MODEL:?Selecciona un modelo del catálogo}" \\
  '{model:$model,messages:[{role:"user",content:"Responde solo con Hola"}]}' |
  curl -sS -i "$OPENAI_BASE_URL/chat/completions" \\
    -H "Authorization: Bearer $CLABE402_API_KEY" \\
    -H "Content-Type: application/json" --data-binary @-`;

const firstPython = `# Dependencia: pip install openai
import os
from openai import APIStatusError, OpenAI

client = OpenAI(
    base_url=os.environ.get("OPENAI_BASE_URL", "https://www.clabe402.xyz/v1"),
    api_key=os.environ["CLABE402_API_KEY"],
)

# 1) Verifica catálogo sin gastar saldo
models = client.models.list()
print("Modelos disponibles:", [m.id for m in models.data])

# 2) Envía una solicitud corta (consume saldo en MXN)
model_id = os.environ["CLABE402_MODEL"]
try:
    res = client.chat.completions.create(
        model=model_id,
        messages=[{"role": "user", "content": "Responde solo con Hola"}],
        max_tokens=32,
    )
    print(res.choices[0].message.content)
    print("Uso:", res.usage)
except APIStatusError as err:
    print(f"HTTP {err.status_code}:", err.body)`;

const firstNode = `// Dependencia: npm install openai (Node 22+)
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: process.env.OPENAI_BASE_URL ?? "https://www.clabe402.xyz/v1",
  apiKey: process.env.CLABE402_API_KEY,
});

// 1) Verifica catálogo sin gastar saldo
const models = await client.models.list();
console.log("Modelos disponibles:", models.data.map((m) => m.id));

// 2) Envía una solicitud corta (consume saldo en MXN)
const model = process.env.CLABE402_MODEL;
if (!model) throw new Error("Exporta CLABE402_MODEL con un id del catálogo.");

try {
  const res = await client.chat.completions.create({
    model,
    messages: [{ role: "user", content: "Responde solo con Hola" }],
    max_tokens: 32,
  });
  console.log(res.choices[0]?.message?.content);
  console.log("Uso:", res.usage);
} catch (err) {
  console.error("Error HTTP:", err?.status, err?.error ?? err);
}`;

const expectedChatJson = `{
  "id": "chatcmpl-ejemplo-01",
  "object": "chat.completion",
  "model": "gemma-4-26b",
  "choices": [
    {
      "index": 0,
      "message": {
        "role": "assistant",
        "content": "Hola"
      },
      "finish_reason": "stop"
    }
  ],
  "usage": {
    "prompt_tokens": 12,
    "completion_tokens": 2,
    "total_tokens": 14
  }
}`;

export const quickstart = (): string => `
<h1>Inicio rápido</h1>
<p class="lead">
  Haz una comprobación sin consumo y envía tu primera solicitud por API en pesos mexicanos.
  Los ejemplos usan <code>https://www.clabe402.xyz</code> para la web y <code>https://www.clabe402.xyz/v1</code> como URL base OpenAI.
</p>

${heading("inicio-rapido", "requisitos", "Requisitos")}
<ul>
  <li>Una cuenta con acceso activo en <a href="https://www.clabe402.xyz/acceso" target="_blank" rel="noopener noreferrer">www.clabe402.xyz/acceso</a> (por voucher o recarga CoDi) y saldo disponible.</li>
  <li><code>curl</code> y <code>jq</code> (o Python 3 / Node 22+ con el SDK oficial <code>openai</code>).</li>
  <li>Tu llave de API con prefijo técnico <code>sk-refill-</code> (nunca la subas a un repositorio).</li>
</ul>

${heading("inicio-rapido", "obtener-llave", "1. Obtén tu llave y distingue las variables")}
<ol>
  <li>Si ya activaste tu acceso en el navegador, vuelve a la página de acceso en <a href="https://www.clabe402.xyz/acceso" target="_blank" rel="noopener noreferrer">www.clabe402.xyz/acceso</a> en ese mismo navegador.</li>
  <li>Haz clic en <strong>Configurar en otra app</strong> en la barra superior.</li>
  <li>En el bloque <strong>Tu API Key</strong>, usa el botón de ojo (<strong>Mostrar API Key</strong>) o haz clic en <strong>Copiar</strong>.</li>
  <li>Si prefieres trabajar desde la terminal sin copiar tu llave del navegador, usa <a href="#/cli"><code>npx clabe402</code></a> para vincular tu terminal con una llave propia e independiente.</li>
</ol>

${table(
  ["Variable", "Valor esperado", "Dónde se usa"],
  [
    ["<code>CLABE402_URL</code>", "<code>https://www.clabe402.xyz</code> (sin <code>/v1</code>)", "Origen de la CLI <code>clabe402</code> y scripts que llaman rutas fuera de <code>/v1</code>."],
    ["<code>OPENAI_BASE_URL</code>", "<code>https://www.clabe402.xyz/v1</code> (termina en <code>/v1</code>)", "SDK oficial de OpenAI, cURL y editores compatibles con Chat Completions / Responses."],
    ["<code>CLABE402_API_KEY</code>", "<code>sk-refill-…</code>", "Variable recomendada para tus scripts y los perfiles generados por la CLI."],
    ["<code>OPENAI_API_KEY</code>", "<code>sk-refill-…</code>", "Solo si tu SDK o herramienta lee exclusivamente esa variable por defecto; en el código de abajo la pasamos explícitamente desde <code>CLABE402_API_KEY</code>."],
  ]
)}

${callout(
  "<strong>Nota sobre identificadores técnicos:</strong> las llaves emitidas por el gateway conservan el prefijo <code>sk-refill-</code> y el encabezado opcional de sesión sigue llamándose <code>X-RefillMX-Session</code>. Úsalos tal como los devuelve la plataforma.",
  "info"
)}

${heading("inicio-rapido", "paso-catalogo", "2. Comprueba tu llave y descubre modelos (sin inferencia)")}
<p>
  Consulta primero <code>GET /v1/models</code> con tu encabezado <code>Authorization: Bearer</code>.
  Esta llamada no ejecuta inferencia ni descuenta saldo, y confirma que tu llave es aceptada incluso cuando el acceso requiere invitación.
</p>
${code("Bash · Paso 1 (sin consumo)", firstCurlCatalog, { highlight: false })}
<p>
  En la respuesta, revisa el campo <code>id</code> de un modelo, sus <code>interfaces</code> soportadas (<code>chat_completions</code>, <code>responses</code>, <code>messages</code>),
  su límite <code>max_output_tokens</code> y <code>pricing_mxn_per_million</code>. Para cambiar de modelo después, solo exporta otro <code>id</code> en <code>CLABE402_MODEL</code>.
</p>

${heading("inicio-rapido", "paso-primera-solicitud", "3. Envía tu primera solicitud (consume saldo)")}
<p>
  Elige un lenguaje. El bloque de cURL supone que ya exportaste <code>OPENAI_BASE_URL</code> y <code>CLABE402_API_KEY</code> en el paso anterior.
</p>
${tabs("qs-lang", [
  { label: "cURL + jq", body: code("Bash · Paso 2 (consume saldo)", firstCurlChat, { highlight: false }) },
  { label: "Python", body: code("Python (openai)", firstPython, { highlight: false }) },
  { label: "Node.js", body: code("Node.js (openai)", firstNode, { highlight: false }) },
])}

${heading("inicio-rapido", "resultado", "Resultado observable")}
<p>
  Recibes <code>HTTP 200 OK</code> con un JSON compatible con OpenAI (extracto ilustrativo con datos ficticios) y tu saldo en <code>GET /v1/account/balance</code> registra un movimiento <code>USAGE_LLM</code> en MXN.
</p>
${code("Respuesta 200 OK (ejemplo ilustrativo)", expectedChatJson)}

${heading("inicio-rapido", "recuperacion", "Cómo recuperarte si falla")}
<ul>
  <li><strong>401 <code>invite_required</code> o <code>invalid_api_key</code>:</strong> verifica que enviaste <code>Authorization: Bearer $CLABE402_API_KEY</code> sin espacios extra y que tu acceso siga vigente en <code>GET /v1/account/access</code>.</li>
  <li><strong>402 <code>payment_required</code>:</strong> el saldo disponible no alcanza para la reserva previa. Consulta <a href="#/pagos-402">Pagos con CoDi y HTTP 402</a> para recargar y reintentar una sola vez con la misma llave.</li>
  <li><strong>404 <code>model_not_found</code>:</strong> el modelo en <code>CLABE402_MODEL</code> no está en <code>GET /v1/models</code>. Consulta el catálogo de nuevo y usa un <code>id</code> exacto.</li>
  <li><strong>503 <code>gpu_warming_up</code> o <code>gpu_paused</code>:</strong> si el modelo es bajo demanda, espera unos segundos y reintenta, o revisa <a href="#/errores">Errores</a>.</li>
</ul>`;

export const chatWeb = (): string => `
<h1>Chat web</h1>
<p class="lead">
  El chat web en <a href="https://www.clabe402.xyz/chat/" target="_blank" rel="noopener noreferrer">www.clabe402.xyz/chat/</a>
  te permite explorar modelos y redactar antes de tener cuenta. Esta página documenta la app web del chat; para la API programática ve a <a href="#/chat">Chat Completions</a>.
</p>

${heading("chat-web", "requisitos", "Requisitos")}
<ul>
  <li>Un navegador moderno (escritorio o móvil) con acceso a <code>https://www.clabe402.xyz/chat/</code>.</li>
  <li>Para enviar mensajes: acceso activado (voucher válido o recarga CoDi confirmada) y saldo disponible.</li>
</ul>

${heading("chat-web", "exploracion", "Qué puedes hacer sin cuenta (modo exploración)")}
<ol>
  <li>Abre <a href="https://www.clabe402.xyz/chat/" target="_blank" rel="noopener noreferrer">www.clabe402.xyz/chat/</a>. Verás la etiqueta <strong>Modo exploración</strong> en la barra superior.</li>
  <li>Puedes navegar la interfaz, consultar el selector de modelos públicos (<code>GET /v1/public/chat-models</code>), elegir profundidad de respuesta (<strong>Rápido</strong>, <strong>Normal</strong> o <strong>A fondo</strong>) y redactar tu mensaje en el cuadro de texto.</li>
  <li>Tu borrador se guarda localmente en el navegador mientras redactas.</li>
  <li>Al hacer clic en <strong>Enviar</strong> (o en una tarjeta de ejemplo) sin acceso activo, no se llama a ningún modelo ni se borra tu texto: se abre el modal <strong>Activa tu acceso anticipado</strong>.</li>
</ol>

${heading("chat-web", "activar", "Cómo activar el acceso")}
<p>Las opciones disponibles dependen de lo que muestre la pantalla en ese momento:</p>
<ul>
  <li><strong>Canjear voucher:</strong> ingresa tu código (por ejemplo <code>CL402-XXXX</code>) directamente en el modal o en la tarjeta <strong>Redime un voucher</strong> de la página de acceso y haz clic en <strong>Canjear voucher</strong>.</li>
  <li><strong>Oportunidades con CoDi en la página de acceso:</strong> desde <strong>Ver oportunidades de acceso</strong> (<a href="https://www.clabe402.xyz/acceso" target="_blank" rel="noopener noreferrer">www.clabe402.xyz/acceso</a>) pueden aparecer tarjetas promocionales de <strong>Recarga con QR CoDi</strong> o <strong>Notificación push CoDi</strong> por <code>$0.01 MXN</code> sujetas a cupo diario. Si el cupo del día terminó, verás <strong>Cupo de hoy agotado</strong>.</li>
</ul>

${callout(
  "<strong>Un pago pendiente o un cupo agotado no equivalen a acceso.</strong> Si iniciaste un cobro promocional que todavía está en espera (<code>pending</code>) o si otra persona tomó el último cupo (<code>not_granted</code>), el chat seguirá bloqueado hasta que tengas acceso concedido y saldo disponible.",
  "warn"
)}

${heading("chat-web", "despues-canje", "Resultado observable después de activar")}
<ol>
  <li>Al canjear un voucher desde el modal de activación, verás la confirmación con tu saldo en MXN y el modal se cerrará.</li>
  <li>Tu borrador permanece en el cuadro de texto y <strong>no se envía automáticamente</strong> al activar. Revísalo y haz clic en <strong>Enviar</strong> cuando quieras mandar el mensaje.</li>
  <li>Si después te quedas sin saldo a mitad de un hilo ya activo, el chat mostrará una tarjeta de recarga CoDi dentro de la conversación y, al confirmarse el pago o canjear un voucher mientras ese flujo sigue abierto, podrá reintentar ese mensaje pausado.</li>
</ol>

${heading("chat-web", "estados", "Estados de la cuenta y del modelo")}
${table(
  ["Estado", "Qué ves en pantalla", "Qué puedes hacer"],
  [
    ["Cuenta activa (<code>active</code>)", "Saldo visible en la barra superior y botón <strong>Enviar</strong> habilitado.", "Conversar normalmente, recargar con CoDi y copiar tu llave en <strong>Configurar en otra app</strong>."],
    ["Saldo insuficiente (<code>insufficient_balance</code>)", "Tu cuenta tiene acceso, pero el saldo no cubre la reserva de un envío.", "Recarga con CoDi ($10, $20 o $50 MXN) desde el panel <strong>Saldo</strong> o desde la tarjeta 402."],
    ["Acceso vencido (<code>expired</code>)", "Etiqueta <strong>Acceso vencido</strong> y aviso de que terminó tu periodo de acceso anticipado.", "Si tu cuenta permite recarga (<code>can_topup: true</code>), haz clic en <strong>Recargar con CoDi</strong> para continuar sin vencimiento."],
    ["Modelo no disponible", "Indicador de estado de GPU o error temporal al solicitar un modelo no publicado o en arranque.", "El chat no sustituye silenciosamente el modelo elegido. Espera a que el modelo esté listo o elige otro disponible en el selector."],
  ]
)}

${heading("chat-web", "recuperacion", "Cómo recuperarte si falla")}
<ul>
  <li><strong>El voucher dice ya usado o vencido:</strong> cada código es de un solo uso; solicita un código vigente o revisa las opciones en la página de acceso.</li>
  <li><strong>El cobro CoDi venció antes de aprobarlo:</strong> no se realizó cargo; genera un QR nuevo o envía otro cobro Push.</li>
  <li><strong>El navegador no recuerda tu sesión:</strong> si abriste ventana privada o borraste datos del sitio, vuelve a iniciar con tu llave en la página de acceso o vincula tu terminal.</li>
</ul>`;

const cliQuick = `# Sin instalación global (requiere Node 22+ y la app destino instalada)
npx clabe402

# O directo al editor desde la carpeta de tu proyecto:
npx clabe402 codex
npx clabe402 claude
npx clabe402 opencode
npx clabe402 grok`;

const cliGlobal = `# Alternativa: instalación global
npm install -g clabe402

# Verificar versión publicada y repositorio
npm view clabe402 version repository.url`;

const cliOps = `# Diagnóstico y consultas (solo lectura; no encienden GPU ni crean cobros)
npx clabe402 doctor
npx clabe402 saldo
npx clabe402 modelos

# Elegir modelo predeterminado local (escribe ~/.config/clabe402/config.json)
npx clabe402 modelos --usar gemma-4-26b

# Recargar saldo con CoDi (crea cobro real de dinero)
npx clabe402 recargar 20 --qr
npx clabe402 recargar 20 --push 5500000000

# Retomar tu último hilo local en la carpeta actual (puede despertar GPU)
npx clabe402 seguir
npx clabe402 seguir --claude

# Cerrar sesión en esta terminal
npx clabe402 logout`;

export const cliPage = (): string => `
<h1>CLI universal (<code>npx clabe402</code>)</h1>
<p class="lead">
  Abre Codex, Claude Code, OpenCode o Grok Build apuntando a Clabe402 sin editar archivos a mano y sin sobrescribir tu proveedor habitual.
</p>

${heading("cli", "requisitos", "Requisitos")}
<ul>
  <li><strong>Node.js 22 o superior</strong> en tu equipo.</li>
  <li>Tener instalada la app que vas a lanzar (<code>codex</code>, <code>claude</code>, <code>opencode</code> o <code>grok</code>) en tu <code>PATH</code>.</li>
  <li>Ejecutar el comando desde la carpeta de tu proyecto.</li>
  <li>El paquete publicado en npm es <code>clabe402</code> (revisado en versión <code>0.1.0</code>; comprueba la versión actual con <code>npm view clabe402 version repository.url</code>).</li>
</ul>

${heading("cli", "npx-vs-global", "1. Ejecutar con npx o instalar globalmente")}
<p>
  Con <code>npx clabe402</code> ejecutas la CLI bajo demanda sin instalar binarios globales. Si la usas diario,
  <code>npm install -g clabe402</code> deja el comando <code>clabe402</code> listo sin descargar el paquete cada vez.
</p>
${tabs("cli-install", [
  { label: "Con npx", body: code("Terminal (npx)", cliQuick, { highlight: false }) },
  { label: "Instalación global", body: code("Terminal (global)", cliGlobal, { highlight: false }) },
])}

${heading("cli", "vincular", "2. Vinculación de terminal, voucher o llave oculta")}
<p>
  La primera vez que ejecutas <code>npx clabe402</code> (o <code>npx clabe402 login</code>), la CLI te ofrece iniciar sesión:
</p>
<ol>
  <li><strong>Vincular con mi cuenta de Clabe402 (recomendado):</strong> la CLI genera un código de 8 letras tipo <code>XXXX-XXXX</code> y abre <code>https://www.clabe402.xyz/vincular</code> en tu navegador.</li>
  <li>En <code>/vincular</code>, haz clic en <strong>Revisar</strong>, confirma que el código coincide exactamente con el de tu terminal y aprueba <strong>solo solicitudes que tú hayas iniciado</strong> con <strong>Aprobar</strong>.</li>
  <li><strong>Resultado observable:</strong> el navegador confirma <em>Terminal vinculada</em> y la CLI recibe su propia llave independiente (guardada en <code>~/.config/clabe402/config.json</code> con permisos <code>0600</code>). Tu llave del navegador no sale del navegador.</li>
  <li>Si eliges <strong>Rechazar</strong> o pasan 5 minutos sin aprobar, la vinculación se cancela (<code>access_denied</code> o <code>expired_token</code>) y la terminal no recibe acceso.</li>
  <li><strong>Alternativas:</strong> usa <code>npx clabe402 login --voucher</code> (pide el código sin mostrarlo en pantalla) o <code>npx clabe402 login --llave</code> (pide tu <code>sk-refill-…</code> oculta), o exporta <code>CLABE402_API_KEY</code> en memoria sin escribirla en disco.</li>
</ol>

${heading("cli", "comandos", "3. Comandos principales y efectos operativos")}
${code("Comandos frecuentes", cliOps, { highlight: false })}

${table(
  ["Comando", "Efecto en GPU o cobros", "Qué hace"],
  [
    ["<code>doctor</code>", badge("Solo lectura", "ok"), "Verifica <code>/health</code>, tu sesión, estado de GPU, modelos, apps instaladas y posibles conflictos en <code>~/.claude/settings.json</code>."],
    ["<code>saldo</code>", badge("Solo lectura", "ok"), "Consulta <code>GET /v1/account/balance</code>: saldo actual, último consumo y cobro pendiente."],
    ["<code>modelos</code>", badge("Solo lectura", "ok"), "Lista <code>GET /v1/models</code>. Con <code>--usar ID</code> o <code>--usar-predeterminado</code> solo actualiza tu configuración local."],
    ["<code>logout</code>", badge("Sin GPU ni cobro", "ok"), "Borra las credenciales locales en <code>config.json</code>. <strong>Solo revoca en el servidor</strong> la llave si fue emitida por vinculación de terminal (<code>device</code>); no revoca llaves de voucher, llave manual ni <code>CLABE402_API_KEY</code>."],
    ["<code>codex</code>, <code>claude</code>, <code>opencode</code>, <code>grok</code>", badge("Puede despertar GPU", "warn"), "Verifica saldo (si es $0 ofrece recargar en modo interactivo), puede llamar <code>POST /v1/warmup</code> si el modelo no es <code>always_on</code> (usa <code>--sin-esperar</code> para omitir la espera) y abre tu app."],
    ["<code>seguir</code> / <code>seguir --claude</code>", badge("Puede despertar GPU", "warn"), "Retoma el último hilo local de Codex o Claude Code en la carpeta actual (con <code>fork</code>/<code>resume</code> o resumen si el contexto ya supera el 80%). Con <code>--modelo ID</code> eliges el modelo; uno siempre encendido no despierta la GPU. En el menú es la fila <em>Retomar tarea</em>."],
    ["<code>antigravity</code>", badge("Sin GPU ni cobro", "ok"), "Explica por qué Antigravity todavía no se conecta: su CLI (<code>agy</code>) solo habla la API de Gemini. No cambia ningún archivo."],
    ["<code>recargar</code>", badge("Crea cobro CoDi real", "no"), "Crea un cobro en <code>POST /v1/charges/codi</code> (por defecto $20 MXN) y espera confirmación SSE. Con <code>--esperar-gpu</code> o <code>--seguir</code> también despierta GPU."],
  ]
)}

<p>En el menú de <code>npx clabe402</code> la tecla <kbd>m</kbd> cambia el modelo (lo mismo que <code>modelos --usar</code>), <kbd>?</kbd> muestra todos los comandos y la última línea enseña el comando equivalente de la fila marcada.</p>

${heading("cli", "matriz-apps", "4. Qué archivo modifica cada app y cómo volver a tu proveedor habitual")}
${table(
  ["App", "Comando", "Protocolo", "Archivo que modifica", "Respaldo", "Volver al proveedor habitual"],
  [
    [
      "<strong>Codex</strong>",
      "<code>npx clabe402 codex</code>",
      "Responses (<code>/v1/responses</code>)",
      "<code>~/.codex/clabe402.config.toml</code> (perfil separado <code>clabe402</code>; no toca <code>config.toml</code>)",
      "<code>.clabe402-backup-YYYYMMDD-HHMMSS</code> si el archivo cambia",
      "Ejecuta <code>codex</code> sin <code>-p clabe402</code> (y borra <code>clabe402.config.toml</code> si deseas).",
    ],
    [
      "<strong>Claude Code</strong>",
      "<code>npx clabe402 claude</code>",
      "Messages (<code>/v1/messages</code>, <code>ANTHROPIC_BASE_URL</code> sin <code>/v1</code> y variables de proceso)",
      "Ningún archivo persistente (usa <code>settings.json</code> temporal en <code>$TMPDIR</code> y lo borra al salir)",
      "No aplica",
      "Sal con <code>/exit</code> y ejecuta <code>claude</code> normalmente.",
    ],
    [
      "<strong>OpenCode</strong>",
      "<code>npx clabe402 opencode</code>",
      "Chat Completions (<code>/v1/chat/completions</code>)",
      "<code>~/.config/opencode/opencode.json</code> (o <code>.jsonc</code>, conservando comentarios y otros proveedores)",
      "<code>.clabe402-backup-YYYYMMDD-HHMMSS</code>",
      "Quita solo el bloque <code>clabe402</code> o restaura el archivo de respaldo, y elige tu modelo habitual.",
    ],
    [
      "<strong>Grok Build</strong>",
      "<code>npx clabe402 grok</code>",
      "Chat Completions (<code>/v1/chat/completions</code>)",
      "<code>~/.grok/config.toml</code> (agrega o actualiza solo <code>[model.clabe402]</code>)",
      "<code>.clabe402-backup-YYYYMMDD-HHMMSS</code>",
      "Ejecuta <code>grok</code> sin <code>--model clabe402</code> y borra <code>[model.clabe402]</code> si deseas.",
    ],
  ]
)}

${callout(
  "<strong>Nivel de pruebas verificado:</strong> los cuatro flujos de la CLI, el respaldo automático y la vinculación <code>/vincular</code> están cubiertos por pruebas automatizadas con gateway y binarios simulados en CI, y el protocolo <code>/v1/messages</code> y <code>/v1/responses</code> cuenta con pruebas de integración contra Postgres local. Antes de depender de una versión nueva de Codex, Claude Code, OpenCode o Grok Build, ejecuta <code>npx clabe402 doctor</code> y valida en una carpeta de prueba.",
  "info"
)}

${heading("cli", "recuperacion", "Cómo recuperarte si falla")}
<ul>
  <li><strong>Código de salida 4 (app no encontrada):</strong> instala primero la app destino o define <code>CLABE402_CODEX_BIN</code> / <code>CLABE402_CLAUDE_BIN</code> / <code>CLABE402_OPENCODE_BIN</code> / <code>CLABE402_GROK_BIN</code>.</li>
  <li><strong>Archivo JSON/TOML inválido:</strong> la CLI no sobreescribe configuraciones rotas; corrige el archivo señalado antes de reintentar.</li>
  <li><strong>Aviso sobre <code>~/.claude/settings.json</code>:</strong> si tienes <code>apiKeyHelper</code> o <code>ANTHROPIC_AUTH_TOKEN</code> fijos, pueden interferir con Claude Code; la CLI pasa <code>--settings</code> temporal, pero revisa lo que reporte <code>doctor</code>.</li>
  <li><strong>402 dentro de la sesión:</strong> ejecuta <code>npx clabe402 recargar</code> en otra terminal (o <code>!clabe402 recargar</code> donde la app soporte comandos shell) y luego retoma con <code>npx clabe402 seguir</code> o reenvía tu último turno.</li>
</ul>`;

const manualCodex = `# Archivo: ~/.codex/clabe402.config.toml (Codex 0.134+)
# Protocolo: OpenAI Responses (/v1/responses)
model = "gemma-4-26b"
model_provider = "clabe402"
model_context_window = 16384
model_auto_compact_token_limit = 12288

[model_providers.clabe402]
name = "Clabe402"
base_url = "https://www.clabe402.xyz/v1"
env_key = "CLABE402_API_KEY"
wire_api = "responses"
stream_idle_timeout_ms = 600000
request_max_retries = 2`;

const manualClaude = `# Sin tocar archivos persistentes (solo esta subshell)
# Nota: ANTHROPIC_BASE_URL NO lleva /v1 al final
(
  unset ANTHROPIC_API_KEY CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY
  export ANTHROPIC_BASE_URL="https://www.clabe402.xyz"
  export ANTHROPIC_AUTH_TOKEN="$CLABE402_API_KEY"
  export ANTHROPIC_MODEL="gemma-4-26b"
  export ANTHROPIC_DEFAULT_OPUS_MODEL="gemma-4-26b"
  export ANTHROPIC_DEFAULT_SONNET_MODEL="gemma-4-26b"
  export ANTHROPIC_DEFAULT_HAIKU_MODEL="gemma-4-26b"
  export CLAUDE_CODE_SUBAGENT_MODEL="gemma-4-26b"
  export CLAUDE_CODE_MAX_CONTEXT_TOKENS=16384
  export CLAUDE_CODE_MAX_OUTPUT_TOKENS=2048
  export CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
  claude --tools Bash,Read,Edit,Write,Glob,Grep
)`;

const manualOpencode = `{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "clabe402": {
      "name": "Clabe402",
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": {
        "baseURL": "https://www.clabe402.xyz/v1",
        "apiKey": "{env:CLABE402_API_KEY}"
      },
      "models": {
        "gemma-4-26b": {
          "capabilities": {
            "tools": true,
            "input": ["text"],
            "output": ["text"]
          },
          "limit": {
            "context": 16384,
            "output": 2048
          }
        }
      }
    }
  }
}`;

const manualGrok = `# Archivo: ~/.grok/config.toml
[model.clabe402]
name = "Clabe402"
model = "gemma-4-26b"
base_url = "https://www.clabe402.xyz/v1"
env_key = "CLABE402_API_KEY"
api_backend = "chat_completions"
context_window = 16384
max_completion_tokens = 2048
max_request_bytes = 3145728`;

const manualKimi = `# Archivo: ~/.kimi-code/config.toml
[providers.clabe402]
type = "openai"
base_url = "https://www.clabe402.xyz/v1"
api_key = "sk-refill-tu-llave-aqui"

[models."clabe402/gemma-4-26b"]
provider = "clabe402"
model = "gemma-4-26b"
max_context_size = 16384
capabilities = ["tool_use"]`;

const manualContinue = `# Archivo: ~/.continue/config.yaml
# Guarda CLABE402_API_KEY en ~/.continue/.env
name: Clabe402
version: 1.0.0
schema: v1
models:
  - name: Clabe402
    provider: openai
    apiBase: https://www.clabe402.xyz/v1
    apiKey: \${{ secrets.CLABE402_API_KEY }}
    model: gemma-4-26b
    defaultCompletionOptions:
      maxTokens: 2048
    roles:
      - chat
      - edit`;

export const connect = (): string => `
<h1>Editores y configuración manual</h1>
<p class="lead">
  Clabe402 expone tres interfaces: <a href="#/chat">Chat Completions</a>, <a href="#/responses">Responses</a> y <a href="#/messages">Messages</a>.
  La forma más rápida para Codex, Claude Code, OpenCode y Grok Build es <a href="#/cli"><code>npx clabe402</code></a>; aquí tienes la alternativa manual y otras apps compatibles.
</p>

${heading("conectar", "requisitos", "Requisitos")}
<ul>
  <li>Una llave válida (<code>sk-refill-…</code>) exportada en <code>CLABE402_API_KEY</code>.</li>
  <li>Un <code>id</code> de modelo vigente tomado de <code>GET /v1/models</code> y su límite <code>max_output_tokens</code>.</li>
</ul>

${heading("conectar", "compatibilidad", "Estado real por herramienta")}
${table(
  ["Herramienta", "Interfaz", "Evidencia vigente", "Configuración"],
  [
    ["<strong>Codex CLI</strong>", "Responses (<code>/v1/responses</code>)", badge("CLI + pruebas gateway", "ok"), "<code>npx clabe402 codex</code> o perfil en <code>~/.codex/clabe402.config.toml</code>."],
    ["<strong>Claude Code</strong>", "Messages (<code>/v1/messages</code>)", badge("CLI + prueba local", "ok"), "<code>npx clabe402 claude</code> o variables de proceso con <code>ANTHROPIC_BASE_URL</code> sin <code>/v1</code>."],
    ["<strong>OpenCode</strong>", "Chat Completions", badge("CLI + pruebas gateway", "ok"), "<code>npx clabe402 opencode</code> o bloque <code>providers.clabe402</code> en <code>opencode.json</code> (v2)."],
    ["<strong>Grok Build</strong>", "Chat Completions", badge("CLI + pruebas gateway", "ok"), "<code>npx clabe402 grok</code> o sección <code>[model.clabe402]</code> en <code>~/.grok/config.toml</code>."],
    ["<strong>Antigravity</strong>", "API de Gemini", badge("Todavía no compatible", "no"), "Su CLI (<code>agy</code>) solo acepta tu cuenta de Google o <code>\"modelProvider\": \"gemini\"</code> con <code>GOOGLE_GEMINI_BASE_URL</code>; no tiene proveedor compatible con OpenAI y el gateway no sirve la API de Gemini. <code>npx clabe402 antigravity</code> lo explica sin tocar nada."],
    ["<strong>Kimi Code</strong>", "Chat Completions", badge("Manual · probado local", "ok"), "Proveedor <code>openai</code> en <code>~/.kimi-code/config.toml</code> (verificado con v2.9 contra gateway local)."],
    ["<strong>Continue</strong>", "Chat Completions", badge("CLI local · IDE sin verificar", "warn"), "<code>~/.continue/config.yaml</code> + <code>~/.continue/.env</code> (probado en CLI <code>cn</code> 1.5; extensión IDE solo documentada)."],
    ["<strong>Cursor, Cline y Zed</strong>", "Chat Completions", badge("Manual OpenAI compatible", "default"), "No cuentan con prueba end-to-end automatizada en esta revisión. Usa URL base <code>https://www.clabe402.xyz/v1</code>, tu llave y <code>max_tokens</code> menor o igual a <code>max_output_tokens</code>."],
  ]
)}

${heading("conectar", "ejemplos-manuales", "Configuración manual paso a paso")}
<p>Reemplaza <code>gemma-4-26b</code> por el <code>id</code> vigente que te devuelva <code>GET /v1/models</code>.</p>
${tabs("manual-apps", [
  {
    label: "Codex",
    body: `${code("~/.codex/clabe402.config.toml", manualCodex, { highlight: false })}
    <p>Inicia con <code>codex -p clabe402</code>. Para volver a OpenAI ejecuta <code>codex</code> sin <code>-p clabe402</code>.</p>`,
  },
  {
    label: "Claude Code",
    body: `${code("Variables de proceso (Bash/Zsh)", manualClaude, { highlight: false })}
    <p>No modifica tu perfil de shell. Al cerrar Claude Code vuelves automáticamente a tu configuración habitual.</p>`,
  },
  {
    label: "OpenCode (v2)",
    body: `${code("~/.config/opencode/opencode.json (extracto)", manualOpencode)}
    <p>Inicia con <code>opencode mini --standalone --model clabe402/gemma-4-26b</code>. Si usas OpenCode 1.x, <code>npx clabe402 opencode</code> adapta automáticamente el esquema.</p>`,
  },
  {
    label: "Grok Build",
    body: `${code("~/.grok/config.toml", manualGrok, { highlight: false })}
    <p>Inicia con <code>grok --model clabe402</code>. Para volver a SpaceXAI ejecuta <code>grok</code> sin esa bandera.</p>`,
  },
  {
    label: "Kimi Code",
    body: `${code("~/.kimi-code/config.toml", manualKimi, { highlight: false })}
    <p>Recuerda proteger permisos del archivo (<code>chmod 600 ~/.kimi-code/config.toml</code>) si guardas la llave ahí.</p>`,
  },
  {
    label: "Continue",
    body: `${code("~/.continue/config.yaml", manualContinue, { highlight: false })}
    <p>Evita guardar la llave directamente en el YAML; usa <code>~/.continue/.env</code>.</p>`,
  },
])}

${heading("conectar", "resultado", "Resultado observable y recuperación")}
<ul>
  <li><strong>Resultado esperado:</strong> la app lista o usa el modelo configurado y cada turno descuenta en MXN dentro de <code>GET /v1/account/balance</code>.</li>
  <li><strong>Error 400 por límite de salida:</strong> ajusta <code>max_tokens</code> / <code>max_output_tokens</code> al valor de <code>max_output_tokens</code> anunciado por <code>GET /v1/models</code> (hasta 16,384 según el modelo y la configuración).</li>
  <li><strong>Error 404 en Claude Code o Codex:</strong> verifica que para Claude Code <code>ANTHROPIC_BASE_URL</code> <strong>no</strong> termine en <code>/v1</code>, y que para Codex <code>base_url</code> <strong>sí</strong> termine en <code>/v1</code>.</li>
</ul>`;
