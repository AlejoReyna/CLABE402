import { callout, code, endpoint, heading, metaStrip, table, tabs } from "../components";

const authHeader = `Authorization: Bearer sk-refill-tu-llave-aqui`;

const publicChatModelsJson = `{
  "object": "list",
  "default": "gemma-4-26b",
  "data": [
    {
      "id": "gemma-4-26b",
      "object": "model",
      "created": 0,
      "owned_by": "refillmx",
      "server_tools": "loop",
      "context_length": 65536,
      "always_on": false,
      "pricing_mxn_per_million": {
        "input": "4.744800",
        "output": "14.234400"
      },
      "name": "Gemma 4",
      "detail": "26B · A4B",
      "available": true,
      "default": true,
      "tier": "on_demand",
      "max_output_tokens": 16384
    }
  ]
}`;

const modelsGeneralJson = `{
  "object": "list",
  "data": [
    {
      "id": "gemma-4-26b",
      "object": "model",
      "created": 0,
      "owned_by": "refillmx",
      "label": "Gemma 4 26B",
      "server_tools": "loop",
      "context_length": 65536,
      "always_on": false,
      "pricing_mxn_per_million": {
        "input": "4.744800",
        "output": "14.234400"
      },
      "max_output_tokens": 16384,
      "default": true,
      "interfaces": [
        "chat_completions",
        "responses",
        "messages"
      ]
    }
  ]
}`;

const chatCurlNormal = `curl -sS -i -X POST "https://www.clabe402.xyz/v1/chat/completions" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemma-4-26b",
    "messages": [
      { "role": "user", "content": "Responde solo con Hola" }
    ],
    "max_tokens": 64
  }'`;

const chatCurlStream = `curl -sS -N -X POST "https://www.clabe402.xyz/v1/chat/completions" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemma-4-26b",
    "messages": [
      { "role": "user", "content": "Responde solo con Hola" }
    ],
    "max_tokens": 64,
    "stream": true,
    "stream_options": { "include_usage": true }
  }'`;

const chatStreamSample = `data: {"id":"chatcmpl-ejemplo","object":"chat.completion.chunk","model":"gemma-4-26b","choices":[{"index":0,"delta":{"role":"assistant","content":"Hola"},"finish_reason":null}]}

data: {"id":"chatcmpl-ejemplo","object":"chat.completion.chunk","model":"gemma-4-26b","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: {"id":"chatcmpl-ejemplo","object":"chat.completion.chunk","model":"gemma-4-26b","choices":[],"usage":{"prompt_tokens":12,"completion_tokens":2,"total_tokens":14}}

data: [DONE]`;

const chatJsonReply = `{
  "id": "chatcmpl-ejemplo-02",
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

const responsesCurl = `curl -sS -i -X POST "https://www.clabe402.xyz/v1/responses" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemma-4-26b",
    "instructions": "Responde de forma breve en español.",
    "input": "Resume qué hace HTTP 402 en una línea.",
    "max_output_tokens": 128
  }'`;

const responsesStreamCurl = `curl -sS -N -X POST "https://www.clabe402.xyz/v1/responses" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemma-4-26b",
    "input": "Di solo Hola",
    "max_output_tokens": 32,
    "stream": true
  }'`;

const responsesReplyJson = `{
  "id": "resp_ejemplo_01",
  "object": "response",
  "created_at": 1797184800,
  "status": "completed",
  "error": null,
  "incomplete_details": null,
  "model": "gemma-4-26b",
  "output": [
    {
      "type": "message",
      "id": "msg_ejemplo_01",
      "status": "completed",
      "role": "assistant",
      "content": [
        {
          "type": "output_text",
          "text": "HTTP 402 indica que falta saldo antes de procesar la solicitud.",
          "annotations": []
        }
      ]
    }
  ],
  "output_text": "HTTP 402 indica que falta saldo antes de procesar la solicitud.",
  "usage": {
    "input_tokens": 24,
    "input_tokens_details": { "cached_tokens": 0 },
    "output_tokens": 16,
    "output_tokens_details": { "reasoning_tokens": 0 },
    "total_tokens": 40
  }
}`;

const responses402Json = `{
  "error": {
    "message": "Saldo insuficiente en Clabe402 (disponible: $0.000000 MXN, requerido: $0.100000 MXN). Recarga con CoDi en: https://www.clabe402.xyz/pay/00000000-0000-4000-8000-000000000404",
    "type": "insufficient_quota",
    "code": "payment_required",
    "param": null,
    "balance_mxn": "0.000000",
    "required_mxn": "0.100000",
    "charge": {
      "id": "00000000-0000-4000-8000-000000000404",
      "method": "link",
      "amount_mxn": "20.000000",
      "status": "PENDING",
      "qr_payload": "<payload-codi-ejemplo>",
      "payment_url": "https://www.clabe402.xyz/pay/00000000-0000-4000-8000-000000000404",
      "expires_at": "2026-12-13T18:36:00Z"
    }
  }
}`;

const messagesCurl = `curl -sS -i -X POST "https://www.clabe402.xyz/v1/messages" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemma-4-26b",
    "max_tokens": 128,
    "messages": [
      { "role": "user", "content": "Responde solo con Hola" }
    ]
  }'`;

const messagesCountCurl = `# Estimación local por longitud de entrada (no consume saldo)
curl -sS -X POST "https://www.clabe402.xyz/v1/messages/count_tokens" \\
  -H "Authorization: Bearer $CLABE402_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "model": "gemma-4-26b",
    "messages": [
      { "role": "user", "content": "Responde solo con Hola" }
    ]
  }'`;

const messagesReplyJson = `{
  "id": "msg_ejemplo_02",
  "type": "message",
  "role": "assistant",
  "model": "gemma-4-26b",
  "content": [
    {
      "type": "text",
      "text": "Hola"
    }
  ],
  "stop_reason": "end_turn",
  "stop_sequence": null,
  "usage": {
    "input_tokens": 12,
    "output_tokens": 2
  }
}`;

const messages402Json = `{
  "type": "error",
  "error": {
    "type": "billing_error",
    "message": "Saldo insuficiente en Clabe402 (disponible: $0.000000 MXN, requerido: $0.100000 MXN). Recarga con: !clabe402 recargar (o en https://www.clabe402.xyz/pay/00000000-0000-4000-8000-000000000405)",
    "code": "payment_required",
    "balance_mxn": "0.000000",
    "required_mxn": "0.100000",
    "charge": {
      "id": "00000000-0000-4000-8000-000000000405",
      "method": "link",
      "amount_mxn": "20.000000",
      "status": "PENDING",
      "qr_payload": "<payload-codi-ejemplo>",
      "payment_url": "https://www.clabe402.xyz/pay/00000000-0000-4000-8000-000000000405",
      "expires_at": "2026-12-13T18:36:00Z"
    }
  }
}`;

const messages529Json = `{
  "type": "error",
  "error": {
    "type": "overloaded_error",
    "message": "El modelo está arrancando. Reintenta en unos segundos.",
    "code": "gpu_warming_up"
  }
}`;

export const auth = (): string => `
<h1>Autenticación</h1>
<p class="lead">
  Todas las rutas privadas de cuenta, recargas, eventos e inferencia usan tu llave en el encabezado
  <code>Authorization: Bearer</code>.
</p>

${code("Encabezado requerido", authHeader, { highlight: false })}

${heading("autenticacion", "como-obtenerla", "Cómo obtener y consultar tu llave")}
<ul>
  <li><strong>Desde la web:</strong> tras activar tu acceso en <a href="https://www.clabe402.xyz/acceso" target="_blank" rel="noopener noreferrer">www.clabe402.xyz/acceso</a>, abre <strong>Configurar en otra app</strong> en ese mismo navegador. En el panel <strong>Tu API Key</strong> puedes mostrarla (<strong>Mostrar API Key</strong>) o copiarla (<strong>Copiar</strong>) mientras tu sesión siga activa.</li>
  <li><strong>Desde la terminal (vinculación):</strong> <code>npx clabe402 login --vincular</code> emite una llave independiente para esa terminal (<code>created_via = terminal</code>) sin exponer la llave del navegador.</li>
  <li><strong>Formato técnico:</strong> todas las llaves empiezan con el prefijo <code>sk-refill-</code> seguido de 43 caracteres base64url. El servidor solo almacena su hash SHA-256.</li>
</ul>

${heading("autenticacion", "publico-vs-privado", "Rutas públicas frente a rutas con invitación")}
${table(
  ["Ruta", "Acceso sin llave", "Notas"],
  [
    ["<code>GET /health</code>", "Pública", "Verificación de disponibilidad del servicio."],
    ["<code>GET /v1/public/config</code>", "Pública", "Anuncia banderas públicas (por ejemplo <code>allow_test_cent</code> y <code>cli_npx</code>)."],
    ["<code>GET /v1/public/chat-models</code>", "Pública", "Catálogo visible en el chat web (en caché de 60 s)."],
    ["<code>GET /v1/models</code>", "Depende del modo de invitación", "Cuando el acceso por invitación está activo, sin credenciales responde <code>401 invite_required</code>. Envíale siempre <code>Authorization: Bearer</code> en scripts y editores."],
    ["<code>POST /v1/chat/completions</code>, <code>/v1/responses</code>, <code>/v1/messages</code>, <code>/v1/account/*</code>, <code>/v1/charges/codi</code>, <code>/v1/events</code>", "Requiere <code>Bearer</code>", "Una llave ausente, mal formada o revocada devuelve <code>401 invalid_api_key</code>."],
  ]
)}

${heading("autenticacion", "revocar", "Revocación y buenas prácticas")}
<ul>
  <li>Guarda la llave en variables de entorno (<code>CLABE402_API_KEY</code>) o en <code>~/.config/clabe402/config.json</code> (permisos <code>0600</code>); nunca la incluyas en código fuente, frontend ni capturas.</li>
  <li>Si vinculaste una terminal y quieres retirar su acceso, ejecuta <code>npx clabe402 logout</code> (llama a <code>POST /v1/account/keys/current/revoke</code> para llaves de terminal). Tu saldo permanece en la cuenta.</li>
  <li><strong>Encabezado opcional de sesión:</strong> <code>X-RefillMX-Session</code> acepta un UUID válido para agrupar solicitudes de una misma conversación y calcular su costo agregado con <a href="#/eventos"><code>POST /v1/threads/notify</code></a>. Si no es un UUID válido, la API responde <code>400 invalid_session</code>.</li>
</ul>`;

export const models = (): string => `
<h1>Modelos</h1>
<p class="lead">
  Clabe402 separa el catálogo público del chat web del catálogo general de la API. Consulta siempre el catálogo vigente antes de fijar un <code>id</code> o un precio en tu código.
</p>

${heading("modelos", "catalogo-chat", "1. Catálogo público del chat web")}
${endpoint("GET", "https://www.clabe402.xyz/v1/public/chat-models")}
${metaStrip(["Auth: Ninguna (pública)", "Cache-Control: public, max-age=60", "Sin consumo ni encendido de GPU"])}
<p>
  Usado por el chat web incluso en modo exploración. Incluye el campo raíz <code>default</code> (el <strong>predeterminado del chat</strong>) y campos de presentación (<code>name</code>, <code>detail</code>, <code>available</code>, <code>tier</code>).
</p>
${code("Respuesta 200 OK (extracto ilustrativo)", publicChatModelsJson)}

${heading("modelos", "catalogo-api", "2. Catálogo general de la API")}
${endpoint("GET", "https://www.clabe402.xyz/v1/models")}
${metaStrip(["Auth recomendada: Bearer sk-refill-…", "401 invite_required sin acceso si invitación está activa", "Sin consumo de saldo"])}
<p>
  Usado por SDKs, cURL, la CLI y editores. El primer modelo de <code>data</code> lleva <code>default: true</code> (el <strong>predeterminado del gateway</strong>, que puede diferir del predeterminado del chat).
</p>
${code("Respuesta 200 OK (extracto ilustrativo)", modelsGeneralJson)}

${table(
  ["Campo", "Tipo", "Para qué sirve"],
  [
    ["<code>id</code>", "string", "Identificador exacto que debes enviar en <code>model</code>."],
    ["<code>interfaces</code>", "string[]", "Interfaces habilitadas para el modelo: <code>chat_completions</code>, <code>responses</code>, <code>messages</code>."],
    ["<code>pricing_mxn_per_million</code>", "<code>{ input, output }</code>", "Tarifa vigente por millón de tokens en MXN (6 decimales). Sujeta a la configuración del entorno."],
    ["<code>max_output_tokens</code>", "integer", "Tope máximo aceptado en <code>max_tokens</code> / <code>max_completion_tokens</code> / <code>max_output_tokens</code>."],
    ["<code>context_length</code>", "integer (opcional)", "Ventana de contexto anunciada del modelo."],
    ["<code>server_tools</code>", "<code>loop</code> | <code>prefetch</code> | <code>off</code>", "Modo de herramientas del servidor (búsqueda web / cálculo / hora)."],
    ["<code>vision</code>", "boolean (opcional)", "Cuando viene en <code>false</code>, el modelo es solo texto y rechaza imágenes con <code>400 model_text_only</code>."],
    ["<code>always_on</code>", "boolean (opcional)", "Indica si el modelo responde sin fase de arranque bajo demanda."],
  ]
)}

${heading("modelos", "sin-fallback", "Sin sustitución silenciosa y modo de enrutamiento")}
${callout(
  "<strong>Sin sustitución automática cuando un modelo falla:</strong> si solicitas un modelo explícito (o cualquier modelo visible del chat) y ese modelo está arrancando (<code>503 gpu_warming_up</code>), pausado (<code>503 gpu_paused</code>), ocupado (<code>429 gpu_busy</code>) o con falla temporal (<code>502</code>), Clabe402 <strong>no lo sustituye silenciosamente</strong> por otro proveedor. En algunos errores puede incluir <code>alternative_model</code> solo como sugerencia para que tú decidas.",
  "warn"
)}
<p>
  De forma opcional, puedes cambiar el modo de enrutamiento de tu cuenta en <code>POST /v1/account/routing</code> enviando
  <code>{ "routing_mode": "manual" }</code> (por defecto, respeta siempre tu modelo) o
  <code>{ "routing_mode": "auto_saver" }</code> (cuando pides el modelo principal y existe un modelo secundario dedicado no gestionado, enruta solicitudes largas o de arquitectura al secundario dedicado).
</p>`;

export const chat = (): string => `
<h1>Chat Completions</h1>
${endpoint("POST", "https://www.clabe402.xyz/v1/chat/completions")}
${metaStrip(["Auth: Bearer sk-refill-…", "Límite de cuerpo: 3 MiB", "Efecto: reserva y descuenta MXN"])}
<p class="lead">
  Interfaz compatible con OpenAI Chat Completions (JSON y streaming SSE). Acepta esquema estricto: cualquier campo desconocido devuelve <code>400 invalid_request</code>.
</p>

${heading("chat", "campos", "Campos principales")}
${table(
  ["Campo", "Tipo", "Reglas y límites"],
  [
    ["<code>model</code>", "string (1–120)", "Obligatorio. Debe existir en <a href=\"#/modelos\"><code>GET /v1/models</code></a>; si no existe, responde <code>404 model_not_found</code>."],
    ["<code>messages</code>", "array (1–512)", "Roles admitidos: <code>system</code>, <code>developer</code>, <code>user</code>, <code>assistant</code> y <code>tool</code>."],
    ["<code>max_tokens</code> o <code>max_completion_tokens</code>", "integer", "Opcional. Envía <strong>solo uno</strong> (enviar ambos devuelve <code>400</code>). Debe ser <code>1</code> hasta <code>max_output_tokens</code> del modelo (tope general de 16,384). Por defecto aplica hasta 4,096."],
    ["<code>stream</code>", "boolean", "Opcional. Con <code>true</code> devuelve SSE terminado en <code>data: [DONE]</code>. El proxy registra el consumo real al cerrar el stream."],
    ["<code>stream_options</code>", "<code>{ include_usage?: boolean }</code>", "Opcional. Solicita el frame final con <code>usage</code> en streaming."],
    ["<code>tools</code> / <code>tool_choice</code> / <code>parallel_tool_calls</code>", "array (≤128) / enum / boolean", "Llamadas a funciones compatibles con OpenAI."],
    ["<code>response_format</code>", "<code>text</code> | <code>json_object</code> | <code>json_schema</code>", "Formato estructurado cuando el modelo lo soporta."],
    ["<code>temperature</code>, <code>top_p</code>, <code>stop</code>, <code>seed</code>", "number / string[]", "<code>temperature</code> 0–2, <code>top_p</code> 0–1, <code>stop</code> hasta 4 cadenas, <code>n</code> solo <code>1</code>."],
    ["Visión (<code>image_url</code>)", "parte en <code>messages[].content</code>", "Admitida solo en modelos con visión. URL <code>https://</code> (≤8192 caracteres) o <code>data:image/(png|jpeg|jpg|webp|gif);base64,…</code> (≤2.6M caracteres). En modelos solo texto devuelve <code>400 model_text_only</code>."],
  ]
)}

${heading("chat", "encabezados", "Encabezados opcionales")}
<ul>
  <li><code>X-RefillMX-Session</code>: UUID para etiquetar solicitudes de la misma sesión.</li>
  <li><code>X-Clabe402-Events: 1</code>: en streaming con herramientas del servidor activas, habilita eventos de actividad y reanudación mediante el encabezado de respuesta <code>X-Clabe402-Stream-Id</code> (ver <a href="#/pagos-402#calculo">reglas de cancelación</a>).</li>
</ul>

${heading("chat", "ejemplos", "Ejemplos copiables (JSON y streaming SSE)")}
${tabs("chat-examples", [
  {
    label: "Normal (JSON)",
    body: `${code("cURL · JSON", chatCurlNormal, { highlight: false })}${code("Respuesta 200 OK (ejemplo ilustrativo)", chatJsonReply)}`,
  },
  {
    label: "Streaming (curl -N)",
    body: `${code("cURL · SSE con -N", chatCurlStream, { highlight: false })}${code("Stream SSE (extracto ilustrativo)", chatStreamSample, { highlight: false })}`,
  },
])}

${heading("chat", "errores-chat", "Errores y siguiente acción")}
<ul>
  <li><code>400 invalid_request</code> / <code>model_text_only</code> / <code>context_length_exceeded</code>: ajusta campos, retira imágenes o recorta el historial.</li>
  <li><code>402 payment_required</code>: saldo insuficiente antes de llamar al modelo (<a href="#/pagos-402">ver guía 402</a>).</li>
  <li><code>413 payload_too_large</code>: el cuerpo supera 3 MiB.</li>
  <li><code>503 gpu_warming_up</code> o <code>gpu_paused</code>: revisa <a href="#/errores">Errores</a>.</li>
</ul>`;

export const responsesPage = (): string => `
<h1>Responses API</h1>
${endpoint("POST", "https://www.clabe402.xyz/v1/responses")}
${metaStrip(["Auth: Bearer sk-refill-…", "Límite de cuerpo: 3 MiB", "Usada por Codex CLI", "Efecto: reserva y descuenta MXN"])}
<p class="lead">
  Implementa el subconjunto de OpenAI Responses API usado por Codex CLI y clientes compatibles, con salida JSON, eventos SSE propios y sugerencia de enlace CoDi en HTTP 402.
</p>

${heading("responses", "subconjunto", "Subconjunto implementado")}
${table(
  ["Campo", "Tipo", "Comportamiento en Clabe402"],
  [
    ["<code>model</code>", "string", "Obligatorio. Debe existir en <code>GET /v1/models</code> (si no, <code>404 model_not_found</code>)."],
    ["<code>input</code>", "string | array (≤4096 ítems)", "Obligatorio (salvo que envíes <code>instructions</code>). Acepta texto, mensajes, <code>function_call</code> y <code>function_call_output</code>. Ítems <code>reasoning</code> se omiten y llamadas sin pareja se limpian."],
    ["<code>instructions</code>", "string", "Opcional. Se inyecta como mensaje de sistema."],
    ["<code>max_output_tokens</code>", "integer", "Opcional. De <code>1</code> hasta el tope del modelo (máximo 16,384). Si se omite, aplica hasta 4,096."],
    ["<code>tools</code> / <code>tool_choice</code>", "array (≤128) / string", "Soporta herramientas <code>function</code> y mapea <code>{ \"type\": \"web_search\" }</code> a búsqueda web del servidor cuando está habilitada."],
    ["<code>stream</code>", "boolean", "Con <code>true</code> emite SSE con <code>sequence_number</code>: <code>response.created</code>, <code>response.in_progress</code>, <code>response.output_item.added</code>, <code>response.content_part.added</code>, <code>response.output_text.delta</code>, <code>response.output_text.done</code>, <code>response.function_call_arguments.delta/done</code>, <code>response.output_item.done</code> y <code>response.completed</code> (o <code>response.failed</code>)."],
    ["Campos ignorados de Codex", "<code>store</code>, <code>previous_response_id</code>, <code>include</code>, <code>reasoning</code>, <code>metadata</code>", "Aceptados sin error (esquema tolerante) y no persistidos en el servidor."],
  ]
)}

${heading("responses", "ejemplos", "Ejemplos copiables")}
${tabs("resp-examples", [
  {
    label: "JSON",
    body: `${code("cURL · POST /v1/responses", responsesCurl, { highlight: false })}${code("Respuesta 200 OK (ejemplo ilustrativo)", responsesReplyJson)}`,
  },
  {
    label: "Streaming SSE",
    body: code("cURL · stream: true", responsesStreamCurl, { highlight: false }),
  },
  {
    label: "Codex CLI",
    body: code("Terminal (CLI universal)", `npx clabe402 codex\n# O con configuración manual:\ncodex -p clabe402`, { highlight: false }),
  },
])}

${heading("responses", "402-responses", "HTTP 402 en Responses (enlace de pago)")}
<p>
  Cuando el servidor tiene <code>PUBLIC_ORIGIN</code> configurado, un 402 en <code>/v1/responses</code> intenta crear un cobro con
  <code>method: "link"</code> e incluye la URL <code>payment_url</code> directamente en el mensaje de error para abrirla desde tu terminal.
  Si <code>PUBLIC_ORIGIN</code> no está configurado, cae a <code>method: "qr"</code> (y si hay límite o indisponibilidad de Pey, <code>charge</code> llega en <code>null</code>).
</p>
${code("HTTP 402 en /v1/responses (ejemplo ilustrativo)", responses402Json)}`;

export const messagesPage = (): string => `
<h1>Messages API (compatible con Anthropic)</h1>
${endpoint("POST", "https://www.clabe402.xyz/v1/messages")}
${metaStrip(["Auth: Bearer sk-refill-…", "Límite de cuerpo: 3 MiB", "Usada por Claude Code", "Efecto: reserva y descuenta MXN"])}
<p class="lead">
  Interfaz de mensajes por bloques pensada para Claude Code y clientes que hablan el protocolo Messages.
  Al configurar <code>ANTHROPIC_BASE_URL</code>, usa el origen <strong>sin <code>/v1</code></strong>: <code>https://www.clabe402.xyz</code>.
</p>

${heading("messages", "campos", "Campos admitidos y particularidades")}
${table(
  ["Campo", "Tipo", "Comportamiento en Clabe402"],
  [
    ["<code>model</code>", "string", "Usa un id de <code>GET /v1/models</code>. <strong>Nota exclusiva de esta ruta:</strong> si Claude Code envía un id ajeno al catálogo en llamadas internas (por ejemplo un modelo auxiliar), el servidor lo mapea al modelo principal del gateway en lugar de fallar con 404."],
    ["<code>messages</code>", "array (1–2048)", "Obligatorio. Roles <code>user</code>, <code>assistant</code> y <code>system</code> con texto o bloques de contenido (<code>text</code>, <code>tool_use</code>, <code>tool_result</code>, imágenes base64/URL)."],
    ["<code>max_tokens</code>", "integer (≥1)", "Obligatorio. Si pides un valor mayor al tope del modelo, se <strong>ajusta automáticamente</strong> al límite permitido en lugar de devolver 400."],
    ["<code>system</code>", "string | array de bloques", "Opcional. Instrucciones de sistema."],
    ["<code>stream</code>", "boolean", "Emite eventos SSE <code>message_start</code>, <code>content_block_start</code>, <code>content_block_delta</code> (<code>text_delta</code> / <code>input_json_delta</code>), <code>content_block_stop</code>, <code>message_delta</code> y <code>message_stop</code> (o <code>error</code>)."],
    ["<code>tools</code> / <code>tool_choice</code>", "array (≤256)", "Convierte herramientas de función y mapea herramientas <code>web_search_*</code> al buscador del servidor respetando <code>max_uses</code>."],
    ["<code>stop_sequences</code>, <code>temperature</code>, <code>top_p</code>", "string[] (≤4) / number", "Opcionales. Campos propios como <code>cache_control</code>, <code>thinking</code> o <code>output_config</code> se ignoran sin error."],
  ]
)}

${heading("messages", "ejemplos", "Ejemplos copiables")}
${tabs("msg-examples", [
  {
    label: "POST /v1/messages",
    body: `${code("cURL · POST /v1/messages", messagesCurl, { highlight: false })}${code("Respuesta 200 OK (ejemplo ilustrativo)", messagesReplyJson)}`,
  },
  {
    label: "Conteo estimado",
    body: `${code("cURL · POST /v1/messages/count_tokens", messagesCountCurl, { highlight: false })}${code("Respuesta 200 OK (estimación)", `{\n  "input_tokens": 31\n}`)}
    <p><code>POST /v1/messages/count_tokens</code> calcula una <strong>estimación</strong> por longitud de entrada (<code>ceil(bytes / 3.5)</code>); no llama al modelo ni cobra saldo, y puede diferir del conteo final del tokenizador.</p>`,
  },
])}

${heading("messages", "errores-adaptados", "Errores adaptados en /v1/messages")}
<p>
  Los errores generados dentro de <code>/v1/messages</code> se devuelven en formato Anthropic (<code>{ "type": "error", "error": { "type", "message", "code" } }</code>).
  Dos diferencias clave respecto a Chat Completions:
</p>
<ul>
  <li><strong>Sin saldo → HTTP <code>402</code> con <code>error.type: "billing_error"</code></strong> (mantiene <code>code: "payment_required"</code>, <code>balance_mxn</code>, <code>required_mxn</code> y <code>charge</code>).</li>
  <li><strong>GPU arrancando (<code>gpu_warming_up</code>) → HTTP <code>529</code> con <code>error.type: "overloaded_error"</code></strong> y encabezados <code>retry-after: 20</code> y <code>x-should-retry: true</code> para que Claude Code reintente limpiamente.</li>
  <li><strong>Nota de middleware:</strong> si falta o es inválida la llave (<code>401</code>) o el cuerpo excede 3 MiB (<code>413</code>), el rechazo ocurre antes de entrar a la ruta y devuelve el formato de error estándar del gateway.</li>
</ul>
${tabs("msg-errors", [
  { label: "402 billing_error", body: code("HTTP 402 · ejemplo ilustrativo", messages402Json) },
  { label: "529 overloaded_error", body: code("HTTP 529 · ejemplo ilustrativo", messages529Json) },
])}`;
