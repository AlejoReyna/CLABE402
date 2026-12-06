/**
 * Ready-to-use RefillMX settings for coding apps that speak OpenAI Chat Completions.
 *
 * Pure functions only (no DOM, no Tauri) so they can be unit-tested and reused by the
 * Conectar tab. Every field name here was checked against each client's current docs;
 * see docs/conectar-apps.md for the sources and which clients were tested end to end.
 */

export type ClientId = "kimi-code" | "opencode" | "continue" | "zed" | "cline" | "cursor" | "env";

/** Files Kubo may write for the user. The desktop side maps each id to a fixed path. */
export type ConfigTarget = "kimi-code" | "opencode" | "opencode-key" | "continue" | "continue-env";

export interface ConnectContext {
  /** Gateway base URL including /v1, e.g. https://refill.example/v1 */
  baseUrl: string;
  apiKey: string;
  model: string;
  modelLabel: string;
  /** Largest max_tokens the gateway accepts (GET /v1/models → max_output_tokens). */
  maxOutput: number;
  /** Context window of the hosted model. */
  context: number;
}

export interface ClientInfo {
  id: ClientId;
  label: string;
  /** One line telling the user where the copied text goes. */
  where: string;
  /** Kubo can write the config file itself (desktop only). */
  autoWrite: boolean;
  /** Language hint for the preview. */
  format: "toml" | "json" | "yaml" | "text" | "shell";
}

/** Qwen3.6 35B A3B on vLLM runs with --max-model-len 16384 (infra/modal/vllm_server.py). */
export const DEFAULT_CONTEXT_TOKENS = 16_384;
/** Gateway default for MAX_COMPLETION_TOKENS (apps/api/src/domain/chat.ts). */
export const DEFAULT_MAX_OUTPUT_TOKENS = 2_048;
export const PROVIDER_ID = "refillmx";
export const MARK_START = "# >>> RefillMX (Kubo) >>>";
export const MARK_END = "# <<< RefillMX (Kubo) <<<";
/** Key file read by opencode through {file:…}, so opencode.json never holds the key. */
export const OPENCODE_KEY_PATH = "~/.config/refillmx/api-key";
export const SECRET_ENV = "REFILLMX_API_KEY";

export const clients: readonly ClientInfo[] = [
  { id: "kimi-code", label: "Kimi Code", where: "~/.kimi-code/config.toml", autoWrite: true, format: "toml" },
  { id: "opencode", label: "opencode", where: "~/.config/opencode/opencode.json", autoWrite: true, format: "json" },
  { id: "continue", label: "Continue", where: "~/.continue/config.yaml (VS Code, JetBrains y cn)", autoWrite: true, format: "yaml" },
  { id: "zed", label: "Zed", where: "settings.json de Zed + variable REFILLMX_API_KEY", autoWrite: false, format: "json" },
  { id: "cline", label: "Cline", where: "Cline → API Provider: OpenAI Compatible", autoWrite: false, format: "text" },
  { id: "cursor", label: "Cursor", where: "Cursor Settings → Models → OpenAI API Key", autoWrite: false, format: "text" },
  { id: "env", label: "Otra app", where: "Cualquier app que acepte URL base de OpenAI", autoWrite: false, format: "shell" },
];

export function clientInfo(id: ClientId): ClientInfo {
  return clients.find((client) => client.id === id) ?? clients[0]!;
}

const tomlString = (value: string) => JSON.stringify(value);
const yamlString = (value: string) => JSON.stringify(value);
const modelAlias = (ctx: ConnectContext) => PROVIDER_ID + "/" + ctx.model;

/** The block Kubo owns inside Kimi Code's config.toml, delimited by markers so it can be replaced later. */
export function kimiBlock(ctx: ConnectContext): string {
  return [
    MARK_START,
    `[providers.${PROVIDER_ID}]`,
    `type = "openai"`,
    `base_url = ${tomlString(ctx.baseUrl)}`,
    `api_key = ${tomlString(ctx.apiKey)}`,
    "",
    `[models.${tomlString(modelAlias(ctx))}]`,
    `provider = "${PROVIDER_ID}"`,
    `model = ${tomlString(ctx.model)}`,
    `max_context_size = ${ctx.context}`,
    `capabilities = ["tool_use"]`,
    MARK_END,
  ].join("\n");
}

function opencodeProvider(ctx: ConnectContext, apiKey: string) {
  return {
    npm: "@ai-sdk/openai-compatible",
    name: "RefillMX",
    options: { baseURL: ctx.baseUrl, apiKey },
    models: {
      [ctx.model]: { name: ctx.modelLabel, limit: { context: ctx.context, output: ctx.maxOutput } },
    },
  };
}

export function continueModelYaml(ctx: ConnectContext, apiKey: string, indent = ""): string {
  return [
    `- name: ${yamlString(ctx.modelLabel + " · RefillMX")}`,
    `  provider: openai`,
    `  model: ${yamlString(ctx.model)}`,
    `  apiBase: ${yamlString(ctx.baseUrl)}`,
    `  apiKey: ${apiKey}`,
    `  defaultCompletionOptions:`,
    `    contextLength: ${ctx.context}`,
    `    maxTokens: ${ctx.maxOutput}`,
    `  roles:`,
    `    - chat`,
    `    - edit`,
    `    - apply`,
  ].map((line) => indent + line).join("\n");
}

/** Text the user pastes by hand. Contains the real key: only ever goes to the clipboard. */
export function copyText(id: ClientId, ctx: ConnectContext): string {
  switch (id) {
    case "kimi-code":
      return `# Pega al final del archivo. Luego: kimi -m ${modelAlias(ctx)}\n` + kimiBlock(ctx) + "\n";
    case "opencode":
      return JSON.stringify({
        $schema: "https://opencode.ai/config.json",
        provider: { [PROVIDER_ID]: opencodeProvider(ctx, ctx.apiKey) },
      }, null, 2) + "\n";
    case "continue":
      return "# Agrega este modelo a la lista models: de ~/.continue/config.yaml\n"
        + continueModelYaml(ctx, yamlString(ctx.apiKey), "  ") + "\n";
    case "zed":
      return JSON.stringify({
        language_models: {
          openai_compatible: {
            [PROVIDER_ID]: {
              api_url: ctx.baseUrl,
              available_models: [{
                name: ctx.model,
                display_name: ctx.modelLabel + " · RefillMX",
                max_tokens: ctx.context,
                max_output_tokens: ctx.maxOutput,
                capabilities: {
                  tools: true, images: false, parallel_tool_calls: false, prompt_cache_key: false,
                  chat_completions: true,
                },
              }],
            },
          },
        },
      }, null, 2) + `\n\n# Zed no guarda llaves en settings.json. Agrega la llave en Agent Settings → LLM Providers,\n# o arranca Zed con: export ${SECRET_ENV}="${ctx.apiKey}"\n`;
    case "cline":
      return [
        "API Provider: OpenAI Compatible",
        "Base URL: " + ctx.baseUrl,
        "API Key: " + ctx.apiKey,
        "Model ID: " + ctx.model,
        "Max Output Tokens: " + ctx.maxOutput,
        "Context Window Size: " + ctx.context,
        "Image Support: no",
      ].join("\n") + "\n";
    case "cursor":
      return [
        "OpenAI API Key: " + ctx.apiKey,
        "Override OpenAI Base URL: " + ctx.baseUrl,
        "Modelo personalizado: " + ctx.model,
        "# Nota: con el override activo, Cursor manda sus modelos OpenAI a esta URL. Apágalo para volver.",
      ].join("\n") + "\n";
    case "env":
      return `export OPENAI_BASE_URL=${tomlString(ctx.baseUrl)}\nexport OPENAI_API_KEY=${tomlString(ctx.apiKey)}\n# Modelo: ${ctx.model}\n`;
  }
}

/** Same text with the key masked, for the on-screen preview. */
export function previewText(id: ClientId, ctx: ConnectContext): string {
  return copyText(id, { ...ctx, apiKey: maskKey(ctx.apiKey) });
}

export function maskKey(key: string): string {
  if (!key) return "(sin llave)";
  return key.slice(0, 10) + "••••" + key.slice(-4);
}

export class ConfigConflict extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigConflict";
  }
}

export interface PlannedWrite {
  target: ConfigTarget;
  content: string;
}

/**
 * Plan the files Kubo writes for a client, merging with what is already there.
 * Throws ConfigConflict when merging would risk breaking the user's own settings.
 */
export function planWrites(id: ClientId, ctx: ConnectContext, read: (target: ConfigTarget) => string | null): PlannedWrite[] {
  switch (id) {
    case "kimi-code":
      return [{ target: "kimi-code", content: mergeKimi(read("kimi-code"), ctx) }];
    case "opencode":
      return [
        { target: "opencode-key", content: ctx.apiKey + "\n" },
        { target: "opencode", content: mergeOpencode(read("opencode"), ctx) },
      ];
    case "continue":
      return [
        { target: "continue-env", content: mergeEnv(read("continue-env"), SECRET_ENV, ctx.apiKey) },
        { target: "continue", content: mergeContinue(read("continue"), ctx) },
      ];
    default:
      throw new ConfigConflict("Esta app se configura desde su propia ventana. Usa Copiar.");
  }
}

export function mergeKimi(existing: string | null, ctx: ConnectContext): string {
  const block = kimiBlock(ctx);
  if (existing === null || existing.trim() === "") {
    return `default_model = ${tomlString(modelAlias(ctx))}\n\n${block}\n`;
  }
  const start = existing.indexOf(MARK_START);
  const end = existing.indexOf(MARK_END);
  if (start !== -1 && end > start) {
    return existing.slice(0, start) + block + existing.slice(end + MARK_END.length);
  }
  if (new RegExp(`^\\s*\\[providers\\.(${PROVIDER_ID}|"${PROVIDER_ID}")\\]`, "m").test(existing)
    || existing.includes(`[models."${PROVIDER_ID}/`)) {
    throw new ConfigConflict("Ya tienes un proveedor «refillmx» escrito a mano en Kimi Code. Copia la configuración y reemplázalo tú.");
  }
  // Top-level keys must come before any [table]; only add default_model when the file has none.
  const withDefault = /^\s*default_model\s*=/m.test(existing)
    ? existing
    : `default_model = ${tomlString(modelAlias(ctx))}\n` + existing;
  return withDefault.replace(/\s*$/, "\n\n") + block + "\n";
}

export function mergeOpencode(existing: string | null, ctx: ConnectContext): string {
  let config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (existing !== null && existing.trim() !== "") {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
      config = parsed as Record<string, unknown>;
    } catch {
      throw new ConfigConflict("Tu opencode.json tiene comentarios o no es JSON simple. Copia la configuración y pégala tú.");
    }
  }
  const providers = (config.provider && typeof config.provider === "object" && !Array.isArray(config.provider))
    ? config.provider as Record<string, unknown>
    : {};
  config.provider = { ...providers, [PROVIDER_ID]: opencodeProvider(ctx, `{file:${OPENCODE_KEY_PATH}}`) };
  if (typeof config.model !== "string") config.model = modelAlias(ctx);
  return JSON.stringify(config, null, 2) + "\n";
}

export function mergeContinue(existing: string | null, ctx: ConnectContext): string {
  const body = [
    MARK_START,
    "name: RefillMX",
    "version: 0.0.1",
    "schema: v1",
    "models:",
    continueModelYaml(ctx, `\${{ secrets.${SECRET_ENV} }}`, "  "),
    MARK_END,
  ].join("\n") + "\n";
  if (existing === null || existing.trim() === "") return body;
  if (existing.trimStart().startsWith(MARK_START)) return body;
  throw new ConfigConflict("Ya tienes un config.yaml de Continue. Copia el modelo y agrégalo a tu lista models:.");
}

/** Set KEY=value in a dotenv file, keeping every other line. */
export function mergeEnv(existing: string | null, name: string, value: string): string {
  const line = `${name}=${value}`;
  const lines = (existing ?? "").split("\n").filter((entry, index, all) => !(index === all.length - 1 && entry === ""));
  let replaced = false;
  const next = lines.map((entry) => {
    if (new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(entry)) {
      replaced = true;
      return line;
    }
    return entry;
  });
  if (!replaced) next.push(line);
  return next.join("\n") + "\n";
}

/** One-line terminal installer. The key is never part of the command or the URL. */
export function installerCommand(origin: string): string {
  return `curl -fsSL ${origin}/install.sh | sh -s -- ${origin}`;
}
