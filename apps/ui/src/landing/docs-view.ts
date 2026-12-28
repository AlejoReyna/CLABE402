import { t } from "./language";

export type DocTabId = "quickstart" | "chat" | "responses" | "anthropic" | "http402";
type CodeLang = "curl" | "ts" | "python";

interface DocSection {
  title: string;
  desc: string;
  endpoint: { method: string; path: string };
  langs: Record<CodeLang, string>;
  extra?: string;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : "&gt;"));
}

function buildDocSections(origin: string, modelId: string): Record<DocTabId, DocSection> {
  const apiBase = `${origin}/v1`;
  const explain402 = t("Explica HTTP 402 en 2 líneas", "Explain HTTP 402 in 2 lines");
  const writeTest = t("Genera un test unitario en TypeScript para validar montos en MXN", "Write a TypeScript unit test that validates MXN amounts");
  return {
    quickstart: {
      title: t("Inicio rápido", "Quickstart"),
      desc: t(
        "Clabe402 expone un API Gateway compatible con los SDKs estándar de OpenAI y Anthropic. Solo necesitas tu API Key en el header Authorization: Bearer y saldo prepago en MXN.",
        "Clabe402 is an API gateway compatible with the standard OpenAI and Anthropic SDKs. All you need is your API key in the Authorization: Bearer header and a prepaid MXN balance.",
      ),
      endpoint: { method: "BASE URL", path: apiBase },
      langs: {
        curl: `curl ${apiBase}/models \\\n  -H "Authorization: Bearer $CLABE402_API_KEY"`,
        ts: `import OpenAI from "openai";\n\nconst client = new OpenAI({\n  baseURL: "${apiBase}",\n  apiKey: process.env.CLABE402_API_KEY,\n});`,
        python: `import os\nfrom openai import OpenAI\n\nclient = OpenAI(\n    base_url="${apiBase}",\n    api_key=os.environ["CLABE402_API_KEY"],\n)`,
      },
      extra: `
        <table class="docs-table">
          <thead><tr><th>${t("Ruta", "Route")}</th><th>${t("Protocolo", "Protocol")}</th><th>${t("Clientes recomendados", "Recommended clients")}</th></tr></thead>
          <tbody>
            <tr><td class="font-digits">GET /v1/models</td><td>${t("Catálogo + tarifas MXN", "Catalog + MXN rates")}</td><td>${t("OpenAI SDK, integraciones propias", "OpenAI SDK, your own integrations")}</td></tr>
            <tr><td class="font-digits">POST /v1/chat/completions</td><td>OpenAI Chat</td><td>OpenCode, Grok Build, OpenAI SDK</td></tr>
            <tr><td class="font-digits">POST /v1/responses</td><td>OpenAI Responses</td><td>${t("Codex CLI, agentes multi-paso", "Codex CLI, multi-step agents")}</td></tr>
            <tr><td class="font-digits">POST /v1/messages</td><td>Anthropic Messages</td><td>Claude Code, Anthropic SDK</td></tr>
            <tr><td class="font-digits">GET /v1/account/balance</td><td>${t("Saldo y movimientos", "Balance and transactions")}</td><td>${t("Dashboards, scripts de monitoreo", "Dashboards, monitoring scripts")}</td></tr>
          </tbody>
        </table>`,
    },
    chat: {
      title: "Chat Completions",
      desc: t(
        "Endpoint estándar compatible con OpenAI con soporte completo para streaming SSE, JSON estructurado y llamadas a herramientas (tool-calling) sobre nuestra GPU NVIDIA RTX PRO 6000.",
        "Standard OpenAI-compatible endpoint with full support for SSE streaming, structured JSON and tool calling on our NVIDIA RTX PRO 6000 GPU.",
      ),
      endpoint: { method: "POST", path: "/v1/chat/completions" },
      langs: {
        curl: `curl ${apiBase}/chat/completions \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer $CLABE402_API_KEY" \\\n  -d '{\n    "model": "${modelId}",\n    "messages": [{"role": "user", "content": "${explain402}"}],\n    "stream": true\n  }'`,
        ts: `const res = await client.chat.completions.create({\n  model: "${modelId}",\n  messages: [{ role: "user", content: "${explain402}" }],\n  stream: true,\n});\nfor await (const chunk of res) {\n  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");\n}`,
        python: `res = client.chat.completions.create(\n    model="${modelId}",\n    messages=[{"role": "user", "content": "${explain402}"}],\n)\nprint(res.choices[0].message.content)`,
      },
    },
    responses: {
      title: "Responses API",
      desc: t(
        "Compatible con perfiles TOML de Codex y flujos de razonamiento multi-paso con streaming tolerante a sesiones largas.",
        "Works with Codex TOML profiles and multi-step reasoning flows, with streaming that tolerates long sessions.",
      ),
      endpoint: { method: "POST", path: "/v1/responses" },
      langs: {
        curl: `curl ${apiBase}/responses \\\n  -H "Content-Type: application/json" \\\n  -H "Authorization: Bearer $CLABE402_API_KEY" \\\n  -d '{\n    "model": "${modelId}",\n    "input": "${writeTest}"\n  }'`,
        ts: `const response = await client.responses.create({\n  model: "${modelId}",\n  input: "${writeTest}",\n});\nconsole.log(response.output_text);`,
        python: `response = client.responses.create(\n    model="${modelId}",\n    input="${writeTest}",\n)\nprint(response.output_text)`,
      },
    },
    anthropic: {
      title: "Anthropic Messages",
      desc: t(
        "Conecta Claude Code o cualquier cliente del SDK de Anthropic apuntando ANTHROPIC_BASE_URL a la raíz de Clabe402 (sin /v1).",
        "Connect Claude Code or any Anthropic SDK client by pointing ANTHROPIC_BASE_URL to the Clabe402 root (without /v1).",
      ),
      endpoint: { method: "POST", path: "/v1/messages" },
      langs: {
        curl: `curl ${apiBase}/messages \\\n  -H "Content-Type: application/json" \\\n  -H "x-api-key: $CLABE402_API_KEY" \\\n  -H "anthropic-version: 2023-06-01" \\\n  -d '{\n    "model": "${modelId}",\n    "max_tokens": 512,\n    "messages": [{"role": "user", "content": "${t("Hola desde Claude Code", "Hello from Claude Code")}"}]\n  }'`,
        ts: `// ${t("En Bash o Zsh para Claude Code:", "In Bash or Zsh for Claude Code:")}\nexport ANTHROPIC_BASE_URL="${origin}"\nexport ANTHROPIC_AUTH_TOKEN="$CLABE402_API_KEY"\nexport ANTHROPIC_MODEL="${modelId}"\nclaude --tools Bash,Read,Edit,Write,Glob,Grep`,
        python: `import os\nimport anthropic\n\nclient = anthropic.Anthropic(\n    base_url="${origin}",\n    api_key=os.environ["CLABE402_API_KEY"],\n)`,
      },
    },
    http402: {
      title: t("HTTP 402 y recargas CoDi", "HTTP 402 and CoDi top-ups"),
      desc: t(
        "Clabe402 opera en prepago estricto en pesos mexicanos. Cuando tu saldo llega a $0.00 MXN, el gateway responde HTTP 402 Payment Required sin generar cargos sorpresa. Las recargas están integradas con CoDi a través del API de Pey con 0% comisión.",
        "Clabe402 is strictly prepaid in Mexican pesos. When your balance reaches $0.00 MXN, the gateway answers HTTP 402 Payment Required and never makes surprise charges. Top-ups are integrated with CoDi through the Pey API at 0% commission.",
      ),
      endpoint: { method: "402", path: t("Payment Required · Recarga instantánea CoDi (Pey API)", "Payment Required · Instant CoDi top-up (Pey API)") },
      langs: {
        curl: `# ${t("Respuesta del gateway cuando se agota el saldo:", "Gateway response when the balance runs out:")}\nHTTP/1.1 402 Payment Required\nContent-Type: application/json\n\n{\n  "error": {\n    "code": "insufficient_balance",\n    "message": "Saldo insuficiente. Recarga en MXN con CoDi."\n  }\n}`,
        ts: `// ${t("Consulta tu saldo disponible y movimientos:", "Check your available balance and transactions:")}\nconst res = await fetch("${apiBase}/account/balance", {\n  headers: { Authorization: "Bearer " + process.env.CLABE402_API_KEY },\n});\nconsole.log(await res.json());`,
        python: `import os\nimport requests\n\nr = requests.get(\n    "${apiBase}/account/balance",\n    headers={"Authorization": f"Bearer {os.environ['CLABE402_API_KEY']}"},\n)\nprint(r.json())`,
      },
    },
  };
}

export function mountDocsView(
  docsView: HTMLElement,
  copyText: (text: string, message: string) => Promise<void>,
) {
  const panel = docsView.querySelector<HTMLElement>("#docs-panel")!;
  const navButtons = [...docsView.querySelectorAll<HTMLButtonElement>("[data-doc-tab]")];
  const origin = location.origin;
  let activeTab: DocTabId = "quickstart";
  let activeLang: CodeLang = "curl";
  let activeModelId = "gemma-4-26b";

  function render() {
    const sections = buildDocSections(origin, activeModelId);
    const doc = sections[activeTab];
    const code = doc.langs[activeLang] ?? doc.langs.curl;

    navButtons.forEach((btn) => {
      const isCurrent = btn.dataset.docTab === activeTab;
      btn.classList.toggle("is-active", isCurrent);
      btn.setAttribute("aria-current", isCurrent ? "page" : "false");
    });

    panel.innerHTML = `
      <article class="doc-card">
        <h2 class="font-display">${escapeHtml(doc.title)}</h2>
        <p>${escapeHtml(doc.desc)}</p>
        <div class="endpoint-pill font-digits">
          <span class="method-badge">${escapeHtml(doc.endpoint.method)}</span>
          <span>${escapeHtml(doc.endpoint.path)}</span>
        </div>
        <div class="code-box">
          <div class="code-box-bar">
            <div class="lang-tabs" role="tablist" aria-label="${t("Lenguaje del ejemplo", "Example language")}">
              <button type="button" role="tab" aria-selected="${activeLang === "curl"}" class="lang-tab${activeLang === "curl" ? " is-active" : ""}" data-doc-lang="curl">cURL</button>
              <button type="button" role="tab" aria-selected="${activeLang === "ts"}" class="lang-tab${activeLang === "ts" ? " is-active" : ""}" data-doc-lang="ts">TypeScript</button>
              <button type="button" role="tab" aria-selected="${activeLang === "python"}" class="lang-tab${activeLang === "python" ? " is-active" : ""}" data-doc-lang="python">Python</button>
            </div>
            <button type="button" class="copy-mini" id="doc-copy-btn">${t("Copiar", "Copy")}</button>
          </div>
          <pre class="font-digits"><code>${escapeHtml(code)}</code></pre>
        </div>
        ${doc.extra ?? ""}
      </article>`;

    panel.querySelector<HTMLButtonElement>("#doc-copy-btn")?.addEventListener("click", () => {
      void copyText(code, t("Ejemplo copiado.", "Example copied."));
    });
    panel.querySelectorAll<HTMLButtonElement>("[data-doc-lang]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeLang = (btn.dataset.docLang as CodeLang) ?? "curl";
        render();
      });
    });
  }

  navButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const tab = btn.dataset.docTab as DocTabId | undefined;
      if (tab) {
        activeTab = tab;
        render();
      }
    });
  });

  render();

  return {
    render,
    setModelId(id: string) {
      if (!id || id === activeModelId) return;
      activeModelId = id;
      render();
    },
  };
}
