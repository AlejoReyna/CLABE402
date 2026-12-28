/**
 * English version of home.html. The build (vite.config.ts) turns the finished page into home.en.html with this
 * dictionary, so the two languages share one markup. A text in home.html that is in neither list stops the build.
 * Texts written by scripts are next to their Spanish version, with t() from ./language.
 *
 * Keys are the text between two tags (or an alt, aria-label or placeholder), with its spaces collapsed.
 */
const english: Record<string, string> = {
  // Head and header
  "Clabe402 — Inteligencia artificial en pesos mexicanos": "Clabe402 — Artificial intelligence in Mexican pesos",
  "Clabe402: modelos de inteligencia artificial abiertos en pesos mexicanos, sobre una GPU dedicada. Compatible con OpenAI y Anthropic, con recargas por CoDi a través del API de Pey.":
    "Clabe402: open AI models priced in Mexican pesos, on a dedicated GPU. Compatible with OpenAI and Anthropic, with CoDi top-ups through the Pey API.",
  "Emblema Clabe402": "Clabe402 emblem",
  "Navegación principal": "Main navigation",
  "Cómo instalar": "How to install",
  "Entrar": "Log in",
  "Explorar el chat": "Explore the chat",

  // Hero
  "Inteligencia artificial": "Open artificial",
  "abierta,": "intelligence,",
  "en pesos mexicanos.": "in Mexican pesos.",
  "Modelos abiertos en GPU dedicada, compatibles con OpenAI y Anthropic. Recargas con CoDi vía Pey, 0% comisión.":
    "Open models on a dedicated GPU, compatible with OpenAI and Anthropic. Top up through Pey with CoDi, Mexico's instant bank payments, at 0% commission.",
  "Ir al chat web": "Go to the web chat",
  "0% comisión": "0% commission",
  "Recarga directa con CoDi vía API de Pey": "Direct CoDi top-ups through the Pey API",
  "3 protocolos": "3 protocols",
  "OpenAI Chat, Responses y Anthropic": "OpenAI Chat, Responses and Anthropic",
  "GPU dedicada": "Dedicated GPU",
  "Media NVIDIA RTX PRO 6000 en Cloud Run": "Half an NVIDIA RTX PRO 6000 on Cloud Run",
  "Animación en partículas plateadas: Sor Juana Inés de la Cruz, Arco de la Independencia y Ajolote de Xochimilco":
    "Animation in silver particles: Sor Juana Inés de la Cruz, the Arch of Independence and a Xochimilco axolotl",

  // Web chat or terminal
  "Tú decides cómo quieres interactuar": "You choose how to use it",
  "Chat web de Clabe402 con el selector de modelo y la caja para escribir": "Clabe402 web chat with the model picker and the message box",
  "Chat web": "Web chat",
  "Escribe desde el navegador.": "Write from your browser.",
  "Tus hilos quedan en tu cuenta y recargas con CoDi en el mismo panel.": "Your threads stay in your account, and you top up with CoDi in the same panel.",
  "Abrir el chat web": "Open the web chat",
  "CLI de Clabe402 en la terminal con Codex, Claude Code, OpenCode y Grok Build": "Clabe402 CLI in the terminal with Codex, Claude Code, OpenCode and Grok Build",
  "Tus agentes de código, en pesos.": "Your coding agents, in pesos.",
  "OpenCode, Claude Code, Codex y Grok Build con tu saldo de Clabe402.": "OpenCode, Claude Code, Codex and Grok Build on your Clabe402 balance.",
  "Copiar": "Copy",
  "Copiar el comando de OpenCode": "Copy the OpenCode command",
  "Copiar el comando de Claude Code": "Copy the Claude Code command",
  "Copiar el comando de Codex": "Copy the Codex command",
  "Copiar el comando de Grok Build": "Copy the Grok Build command",
  "La primera vez te pregunta cómo entrar a tu cuenta.": "The first time, it asks how you want to log in.",
  "Elige tu app y sigue los pasos para configurarla.": "Pick your app and follow the steps to set it up.",
  "Ver la guía completa de instalación →": "See the full installation guide →",

  // From pesos to tokens
  "De pesos a tokens": "From pesos to tokens",
  "Cada peso se convierte directo en tokens.": "Every peso turns straight into tokens.",
  "Sin dólares, sin spreads ocultos ni suscripciones. Elige un monto en MXN y revisa cuántos tokens y sesiones reales rinde según las tarifas del catálogo.":
    "No dollars, no hidden spreads, no subscriptions. Pick an amount in MXN and see how many tokens and real sessions it buys at catalog rates.",
  "Recarga en MXN": "Top-up in MXN",
  "Montos rápidos en pesos mexicanos": "Quick amounts in Mexican pesos",
  "Monto de recarga en pesos mexicanos": "Top-up amount in Mexican pesos",
  "Tarifa de referencia · catálogo abierto": "Reference rate · open catalog",
  "Modelo del catálogo": "Catalog model",
  "Tokens de entrada": "Input tokens",
  "Tokens de salida": "Output tokens",
  "Rendimiento mixto estimado (3:1)": "Estimated mixed yield (3:1)",
  "tokens de entrada y salida combinados": "input and output tokens combined",
  "Solo entrada": "Input only",
  "lectura de código y contexto": "reading code and context",
  "Solo salida": "Output only",
  "702 mil": "702 K",
  "generación de respuestas": "generating answers",
  "Conversaciones": "Conversations",
  "turnos completos de chat": "complete chat turns",
  "Sesiones de código": "Coding sessions",
  "hilos en CLI o agente": "CLI or agent threads",
  "Recarga $20.00 MXN (0% comisión CoDi) → descuento exacto por token → corte en $0.00 MXN (HTTP 402)":
    "Top up $20.00 MXN (0% CoDi commission) → exact charge per token → stops at $0.00 MXN (HTTP 402)",
  "Descuento exacto por token": "Exact charge per token",
  "Cada petición descuenta el consumo real de": "Each request deducts the actual",
  "y": "and",
  "directo en MXN, sin conversión a dólares ni comisiones ocultas.": "you used, directly in MXN, with no dollar conversion or hidden fees.",
  "0% comisión al recargar": "0% commission on top-ups",
  "Integrado con CoDi a través del API de Pey: si recargas": "Integrated with CoDi through the Pey API: if you top up",
  ", entran íntegros": ", the full",
  "a tu saldo.": "goes into your balance.",
  "Corte limpio con HTTP 402": "A clean stop with HTTP 402",
  "Al llegar a": "When you reach",
  ", el gateway responde": ", the gateway answers",
  ". Jamás hay cargos automáticos ni sorpresas en tu estado de cuenta.": ". There are never automatic charges or surprises on your statement.",

  // Infrastructure
  "Infraestructura dedicada": "Dedicated infrastructure",
  "GPU dedicada, latencia real y costos en pesos.": "Dedicated GPU, real latency and costs in pesos.",
  "Sin revender créditos en dólares ni márgenes ocultos. Ejecutamos modelos de pesos abiertos en una GPU dedicada a Clabe402 para servir texto, código y agentes a precio transparente por millón de tokens.":
    "No reselling of dollar credits and no hidden margins. We run open-weight models on a GPU dedicated to Clabe402 to serve text, code and agents at a transparent price per million tokens.",
  "Bajo demanda": "On demand",
  "Ilustración de un acelerador GPU para centro de datos": "Illustration of a data center GPU accelerator",
  "Google Cloud Run · Motor vLLM": "Google Cloud Run · vLLM engine",
  "Media RTX PRO 6000 dedicada a Gemma 4 26B. Atiende el chat web y la API de OpenCode, Claude Code, Codex y Grok Build, y se enciende cuando llega tráfico para no pagar horas ociosas.":
    "Half an RTX PRO 6000 dedicated to Gemma 4 26B. It serves the web chat and the API behind OpenCode, Claude Code, Codex and Grok Build, and it turns on when traffic arrives so nobody pays for idle hours.",
  "Memoria": "Memory",
  "Modelo": "Model",
  "Facturación": "Billing",
  "01 / PAGO LOCAL": "01 / LOCAL PAYMENT",
  "Desde tu banco, en segundos": "From your bank, in seconds",
  "Escanea el QR o aprueba la notificación push CoDi en tu app bancaria. Tu saldo en MXN se acredita al instante sin comisiones.":
    "Scan the QR code or approve the CoDi push notification in your banking app. Your MXN balance is credited instantly, with no fees.",
  "Un solo cambio en tu SDK": "One change in your SDK",
  "Apunta tu base URL a Clabe402 y sigue usando tus flujos actuales de Chat Completions, Responses o Anthropic Messages.":
    "Point your base URL to Clabe402 and keep your current Chat Completions, Responses or Anthropic Messages flows.",
  "03 / CERO AMARRES": "03 / NO STRINGS",
  "Pagas solo lo que consumes": "Pay only for what you use",
  "Sin suscripciones de $20 USD al mes ni cargos automáticos. Cuando se acaba tu saldo, el gateway responde HTTP 402 claro y auditable.":
    "No $20 USD monthly subscriptions and no automatic charges. When your balance runs out, the gateway answers with a clear, auditable HTTP 402.",

  // CETis story
  "Prueba real de Clabe402 en la Secundaria Felipe de Jesús Jasso con Sergio, estudiante del CETis Montemorelos":
    "Real test of Clabe402 at Felipe de Jesús Jasso middle school with Sergio, a student at CETis Montemorelos (video in Spanish)",
  "Probado en vivo en una secundaria pública.": "Tested live at a public middle school.",
  "Volvimos a la Secundaria Felipe de Jesús Jasso, con permiso de la dirección, para hacer la primera prueba real junto a Sergio, estudiante del CETis Montemorelos en su servicio social. Sin tarjeta ni cuentas en dólares: solo saldo en pesos vía CoDi y los mismos modelos de frontera.":
    "We went back to Felipe de Jesús Jasso middle school, with the school administration's permission, for the first real test, together with Sergio, a student at the CETis Montemorelos technical high school completing student community service. No card and no dollar accounts: just a peso balance through CoDi and the same frontier models.",
  "01 / LUGAR": "01 / PLACE",
  "Secundaria Felipe de Jesús Jasso · grabación autorizada": "Felipe de Jesús Jasso middle school · filmed with permission",
  "02 / PRUEBA REAL": "02 / REAL TEST",
  "Sergio (CETis Montemorelos) usando Clabe402 desde cero": "Sergio (CETis Montemorelos) using Clabe402 from scratch",
  "03 / ACCESO LOCAL": "03 / LOCAL ACCESS",
  "Recarga en MXN con CoDi, sin tarjeta ni suscripciones USD": "MXN top-ups with CoDi, no card and no USD subscriptions",

  // How to install
  "Conecta tu terminal en un comando.": "Connect your terminal with one command.",
  "Usa tu saldo de Clabe402 en tu CLI favorita sin cambiar tu flujo de trabajo. Corre el comando directo o copia el perfil manual para OpenCode, Claude Code, Codex o Grok Build.":
    "Use your Clabe402 balance in your favorite CLI without changing how you work. Run the command or copy the manual profile for OpenCode, Claude Code, Codex or Grok Build.",
  "Tu API Key": "Your API key",
  "Mostrar API Key": "Show API key",
  "Copiar API Key": "Copy API key",
  "Elegir app": "Choose an app",
  "App anterior": "Previous app",
  "Siguiente app": "Next app",
  "La primera vez podrás vincular tu terminal en": "The first time, you can link your terminal at",
  "o canjear un voucher directo.": "or redeem a voucher directly.",
  "Configuración manual avanzada": "Advanced manual setup",
  "Abrir el CLI": "Open the CLI",
  "Inicia tu sesión apuntando directo a la GPU de Clabe402.": "Start your session pointed straight at the Clabe402 GPU.",
  "Volver a la normalidad (": "Back to normal (",
  "Páginas del carrusel": "Carousel pages",
  "Ver OpenCode": "Show OpenCode",
  "Ver Claude Code": "Show Claude Code",
  "Ver Codex": "Show Codex",
  "Ver Grok Build": "Show Grok Build",

  // Closing
  "¿Qué vas a": "What will you",
  "construir?": "build?",
  "Abre el chat web o conecta tu terminal en segundos. GPU dedicada, protocolo abierto y recargas en pesos mexicanos con CoDi — sin tarjetas internacionales ni suscripciones.":
    "Open the web chat or connect your terminal in seconds. Dedicated GPU, open protocol and top-ups in Mexican pesos with CoDi, with no international cards or subscriptions.",
  "Ver documentación API": "See the API docs",

  // Built-in docs (#docs-view)
  "Referencia técnica": "Technical reference",
  "Documentación de Clabe402": "Clabe402 documentation",
  "Gateway compatible con OpenAI y Anthropic respaldado por saldo prepago en pesos mexicanos.":
    "OpenAI- and Anthropic-compatible gateway backed by a prepaid balance in Mexican pesos.",
  "← Volver al inicio": "← Back to home",
  "Secciones de documentación": "Documentation sections",
  "Guía API": "API guide",
  "Inicio rápido": "Quickstart",
  "HTTP 402 y CoDi": "HTTP 402 and CoDi",

  // Footer and email login
  "Pagos integrados con CoDi a través del API de Pey": "Payments integrated with CoDi through the Pey API",
  "Entra con tu correo": "Log in with your email",
  "Cerrar": "Close",
  "Te mandamos un código de 6 dígitos por correo. Si es tu primera vez, creamos tu cuenta con saldo":
    "We'll email you a 6-digit code. If it's your first time, we create your account with a balance of",
  "para recargar con CoDi cuando quieras.": "that you can top up with CoDi whenever you want.",
  "Correo electrónico": "Email",
  "tu@correo.com": "you@example.com",
  "Código de 6 dígitos": "6-digit code",
  "Enviarme un código": "Send me a code",
};

/** Names, commands and labels that read the same in both languages. */
const same = new Set([
  "CLABE402", "CLABE", "Clabe402", "Docs", "EN", "ES", "English", "Español", "Terminal", "OpenCode", "Claude Code",
  "Codex", "Grok Build", "npx clabe402", "npx clabe402 opencode", "npx clabe402 claude", "npx clabe402 codex",
  "npx clabe402 grok", "prompt_tokens", "completion_tokens", "HTTP 402 Payment Required", "Google Cloud Run · us-central1",
  "NVIDIA RTX PRO 6000 · ½ GPU, 48 GB", "48 GB VRAM", "Gemma 4 26B", "MXN / token", "02 / DROP-IN API", "/vincular",
  "Base URL", "CLABE402 · HTTP 402", "Chat Completions", "Responses API", "Anthropic Messages",
  "Clabe402 · Hackatón México 2026",
]);

/** Figures such as "$20.00 MXN", "$4.74 MXN / 1M", "1.40 M" or "~583", and marks without letters. */
const figure = /^[^\p{L}]*(?:MXN|M)?(?: \/ 1M)?$/u;

/** Comments, scripts and styles stay whole; then tags; then the text between them. */
const TOKENS = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<[^>]+>|[^<]+/g;

export function translateHome(html: string): string {
  const missing = new Set<string>();
  const unused = new Set(Object.keys(english));
  const translate = (spanish: string) => {
    const key = spanish.replace(/\s+/g, " ").trim();
    if (same.has(key) || figure.test(key)) return spanish;
    const text = english[key];
    if (text === undefined) {
      missing.add(key);
      return spanish;
    }
    unused.delete(key);
    return /^\s*/.exec(spanish)![0] + text + /\s*$/.exec(spanish)![0];
  };

  const page = html.replace(TOKENS, (token) => {
    if (/^<(?:!|\/|script\b|style\b)/.test(token)) return token;
    if (!token.startsWith("<")) return translate(token);
    if (token.startsWith("<html")) return token.replace(/lang="[^"]*"/, 'lang="en"');
    const attributes = token.startsWith('<meta name="description"') ? /(\scontent)="([^"]*)"/g
      : /(\s(?:alt|aria-label|placeholder))="([^"]*)"/g;
    return token.replace(attributes, (_, name: string, value: string) => `${name}="${translate(value)}"`);
  });

  const list = (texts: Set<string>) => [...texts].map((text) => `\n  - ${text}`).join("");
  if (missing.size) throw new Error(`home.html tiene textos sin versión en inglés; agrégalos a src/landing/home-en.ts:${list(missing)}`);
  if (unused.size) throw new Error(`src/landing/home-en.ts traduce textos que ya no están en home.html; quítalos:${list(unused)}`);
  return page;
}
