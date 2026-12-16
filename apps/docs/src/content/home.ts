import { exchange, pills } from "../components";

const heroRequest = `
POST /v1/chat/completions
Host: www.clabe402.xyz
Authorization: Bearer sk-refill-ejemplo

{
  "model": "gemma-4-26b",
  "messages": [
    { "role": "user", "content": "Hola" }
  ]
}`;

const heroOk = `
200 OK

{
  "object": "chat.completion",
  "model": "gemma-4-26b",
  "choices": [
    {
      "index": 0,
      "message": { "role": "assistant", "content": "Hola" },
      "finish_reason": "stop"
    }
  ],
  "usage": { "prompt_tokens": 12, "completion_tokens": 2 }
}`;

const hero402 = `
402 Payment Required

{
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

export const home = (): string => `
<section class="hero">
  <div class="eagle-bg" aria-hidden="true"></div>
  <div class="hero-copy">
    <span class="hero-eyebrow">GPU NVIDIA RTX PRO 6000 en Google Cloud · Integrado con CoDi a través del API de Pey</span>
    <h1>Usa IA desde tu editor y <span class="silver-gradient">paga en pesos</span></h1>
    <p class="lead">
      Conecta tu app a Clabe402. Si el saldo no alcanza, recarga con CoDi y vuelve a usar la misma llave.
    </p>
    <div class="cta">
      <a class="btn primary" href="#/inicio-rapido">Hacer mi primera solicitud</a>
      <a class="btn" href="#/cli">Conectar mi editor</a>
      <a class="btn subtle" href="https://www.clabe402.xyz/chat/" target="_blank" rel="noopener noreferrer">Explorar el chat ↗</a>
    </div>
  </div>
  <div class="hero-card">
    ${pills("hero", [
      {
        label: "Con saldo",
        body: exchange(
          heroRequest,
          "Tú recibes",
          heroOk,
          "Ejemplo ilustrativo con datos ficticios. El costo real se descuenta en MXN al liquidar el uso."
        ),
      },
      {
        label: "Sin saldo (402)",
        body: exchange(
          heroRequest,
          "Tú recibes, cuando no alcanza",
          hero402,
          "Ejemplo ilustrativo. HTTP 402 se devuelve antes de llamar al modelo y puede traer charge o null."
        ),
      },
    ])}
  </div>
</section>

<section class="band" aria-labelledby="home-gpu">
  <div class="band-copy">
    <h2 id="home-gpu">Corre en una GPU NVIDIA RTX PRO 6000 en Google Cloud</h2>
    <p>
      Cada token sale de <strong>Gemma 4 26B</strong> servido con vLLM en <strong>Google Cloud Run</strong>, sobre media
      <strong>NVIDIA RTX PRO 6000 Blackwell</strong> (48 GB de VRAM). La GPU se enciende cuando llega trabajo y se apaga sola sin tráfico.
    </p>
    <ol class="steps">
      <li>
        <span class="n">GPU</span>
        <div>
          <h3>NVIDIA RTX PRO 6000 Blackwell</h3>
          <p>Media tarjeta de 96 GB GDDR7. Los pesos en formato NVFP4 aprovechan sus Tensor Cores de 4 bits.</p>
        </div>
      </li>
      <li>
        <span class="n">GCP</span>
        <div>
          <h3>Cloud Run en us-central1</h3>
          <p>Escala a cero, hasta 16 respuestas a la vez. Los pesos viven en Cloud Storage y la llave de vLLM en Secret Manager.</p>
        </div>
      </li>
      <li>
        <span class="n">AWS</span>
        <div>
          <h3>Gateway, saldo y correo</h3>
          <p>AWS Lightsail corre el gateway y la base del libro mayor en MXN; Amazon SES envía los correos.</p>
        </div>
      </li>
    </ol>
    <div class="cta">
      <a class="btn" href="#/infraestructura">Ver la infraestructura completa</a>
    </div>
  </div>
</section>

<section class="band">
  <div class="band-copy">
    <h2>Tu primera solicitud en tres pasos</h2>
    <ol class="steps">
      <li>
        <span class="n">01</span>
        <div>
          <h3>Activa tu acceso y obtén tu llave</h3>
          <p>
            Explora el <a href="#/chat-web">chat web</a> sin cuenta o activa acceso anticipado en
            <a href="https://www.clabe402.xyz/" target="_blank" rel="noopener noreferrer">www.clabe402.xyz</a>
            con un voucher o CoDi. Después abre <strong>Configurar en otra app</strong> para copiar <strong>Tu API Key</strong>,
            o vincula tu terminal con <code>npx clabe402</code>.
          </p>
        </div>
      </li>
      <li>
        <span class="n">02</span>
        <div>
          <h3>Consulta el catálogo y elige modelo</h3>
          <p>
            Comprueba <code>GET /v1/models</code> con tu llave antes de gastar saldo. Revisa <code>id</code>,
            <code>interfaces</code>, <code>max_output_tokens</code> y <code>pricing_mxn_per_million</code>.
          </p>
        </div>
      </li>
      <li>
        <span class="n">03</span>
        <div>
          <h3>Envía tu solicitud o conecta tu editor</h3>
          <p>
            Usa <code>POST /v1/chat/completions</code>, <code>/v1/responses</code> (Codex) o <code>/v1/messages</code> (Claude Code).
            Si recibes <a href="#/pagos-402"><code>402</code></a>, recarga en pesos con CoDi y reenvía una sola vez con la misma llave.
          </p>
        </div>
      </li>
    </ol>
  </div>
</section>

<section class="cards" aria-label="Rutas principales">
  <a href="#/chat-web">
    <h3>Chat web →</h3>
    <p>Qué puedes hacer en modo exploración, cómo activar acceso y qué pasa con tu borrador.</p>
  </a>
  <a href="#/cli">
    <h3>CLI universal →</h3>
    <p>Abre Codex, Claude Code, OpenCode o Grok Build con <code>npx clabe402</code> y revierte sin dañar tu configuración.</p>
  </a>
  <a href="#/pagos-402">
    <h3>Saldo, CoDi y 402 →</h3>
    <p>Reserva previa, liquidación en MXN, cobros CoDi (QR, Push, enlace) y reintento seguro.</p>
  </a>
  <a href="#/errores">
    <h3>Errores y diagnóstico →</h3>
    <p>Guía por código HTTP (400, 401, 402, 403, 429, 503, 529) en las tres interfaces.</p>
  </a>
</section>

<footer class="foot">
  <div>
    <p class="group">Primeros pasos</p>
    <a href="#/inicio-rapido">Inicio rápido</a>
    <a href="#/chat-web">Chat web</a>
    <a href="#/cli">CLI universal</a>
    <a href="#/conectar">Editores y configuración manual</a>
  </div>
  <div>
    <p class="group">Referencia de la API</p>
    <a href="#/autenticacion">Autenticación</a>
    <a href="#/modelos">Modelos</a>
    <a href="#/chat">Chat Completions</a>
    <a href="#/responses">Responses</a>
    <a href="#/messages">Messages</a>
  </div>
  <div>
    <p class="group">Cuenta y operación</p>
    <a href="#/pagos-402">Pagos con CoDi y 402</a>
    <a href="#/saldo">Cuenta y saldo</a>
    <a href="#/recargas">Recargas CoDi</a>
    <a href="#/eventos">Kubo y eventos SSE</a>
    <a href="#/errores">Errores</a>
    <a href="#/infraestructura">Infraestructura</a>
    <a href="#/cambios">Registro de cambios</a>
  </div>
</footer>
<p class="foot-note">
  Clabe402 ofrece inferencia propia de modelos de pesos abiertos con créditos de cómputo en MXN (no retirables en efectivo).
  Recarga integrada con CoDi a través del API de Pey. Esta documentación es estática y no realiza solicitudes ni cobros desde el navegador.
</p>`;
