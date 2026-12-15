import type { AgentAdapter } from "./types.js";

export const ANTIGRAVITY_DOCS = "https://antigravity.google/docs/cli/getting-started";

/**
 * Google's Antigravity CLI (`agy`). Its only documented provider besides a Google account is the Gemini API
 * (`modelProvider: "gemini"`, GEMINI_API_KEY and, for another endpoint, GOOGLE_GEMINI_BASE_URL). It has no
 * OpenAI-compatible provider, and the gateway serves Chat Completions, Responses and Messages, not
 * generateContent. So the CLI only explains this and changes nothing until the gateway speaks the Gemini API.
 */
export const antigravity: AgentAdapter = {
  id: "antigravity",
  name: "Antigravity",
  interface: "gemini",
  bin: "agy",
  binEnv: "CLABE402_ANTIGRAVITY_BIN",
  docs: ANTIGRAVITY_DOCS,
  install: (platform) => platform === "win32"
    ? ["irm https://antigravity.google/cli/install.ps1 | iex"]
    : ["curl -fsSL https://antigravity.google/cli/install.sh | bash"],
  configFiles: () => [],
  unsupported: [
    "Antigravity todavía no se puede conectar a Clabe402.",
    "",
    "Su CLI (agy) solo usa modelos con tu cuenta de Google o con la API",
    "de Gemini (\"modelProvider\": \"gemini\" y GOOGLE_GEMINI_BASE_URL).",
    "No acepta un proveedor compatible con OpenAI, y Clabe402 habla el",
    "formato de OpenAI y el de Anthropic, no el de Gemini.",
    "",
    "Por eso no cambié nada: ni tu settings.json de Antigravity ni tu sesión.",
    "Mientras tanto usa tu saldo con Codex, Claude Code, OpenCode o Grok Build.",
  ],
  async prepare() {
    throw new Error("Antigravity todavía no se puede conectar a Clabe402.");
  },
};
