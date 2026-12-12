import { isDeepStrictEqual } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "smol-toml";
import { readIfExists, updateFile } from "../fsutil.js";
import { ConfigFileError } from "./config-error.js";
import type { AgentAdapter } from "./types.js";

export const MODEL_KEY = "clabe402";

export function grokHome(env: NodeJS.ProcessEnv = process.env) {
  return env.GROK_HOME ?? join(homedir(), ".grok");
}

export const grokConfigPath = (env: NodeJS.ProcessEnv = process.env) => join(grokHome(env), "config.toml");

/** Fields documented for a custom model in Grok Build's config.toml. The key is read from CLABE402_API_KEY. */
export function modelTable(gateway: string, model: { id: string; label: string; contextWindow: number; maxOutputTokens: number }) {
  return {
    name: "Clabe402",
    description: `${model.label} · saldo en pesos`,
    model: model.id,
    base_url: gateway + "/v1",
    env_key: "CLABE402_API_KEY",
    api_backend: "chat_completions",
    context_window: model.contextWindow,
    max_completion_tokens: model.maxOutputTokens,
  };
}

const header = /^[ \t]*\[[ \t]*model[ \t]*\.[ \t]*("clabe402"|'clabe402'|clabe402)[ \t]*\][ \t]*(#.*)?$/;
const anyHeader = /^[ \t]*\[/;

/** smol-toml returns objects without a prototype; compare values only. */
const plain = (value: unknown): unknown => value === undefined ? undefined
  : JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? `${item}n` : item));

/**
 * Adds or replaces only the [model.clabe402] table. Everything else in the file (other models, comments,
 * order) stays as it was. The result is parsed again and must equal the original plus this one table;
 * otherwise nothing is written.
 */
export function upsertModel(text: string | undefined, path: string, table: ReturnType<typeof modelTable>) {
  const source = text ?? "";
  let before: Record<string, unknown>;
  try {
    before = parse(source) as Record<string, unknown>;
  } catch (error) {
    throw new ConfigFileError(path, `no es TOML válido (${error instanceof Error ? error.message.split("\n")[0] : "error de formato"})`);
  }
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const block = (`[model.${MODEL_KEY}]\n` + stringify(table)).trimEnd().split("\n");
  const lines = source === "" ? [] : source.split(/\r?\n/);
  const start = lines.findIndex((line) => header.test(line));
  let next: string[];
  if (start >= 0) {
    let end = start + 1;
    while (end < lines.length && !anyHeader.test(lines[end]!)) end++;
    // Keep blank lines and comments that belong to the next table.
    while (end > start + 1 && /^\s*(#.*)?$/.test(lines[end - 1]!)) end--;
    next = [...lines.slice(0, start), ...block, ...lines.slice(end)];
  } else {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    next = [...lines, ...(lines.length ? [""] : []), ...block];
  }
  const result = next.join(eol).replace(/(\r?\n)*$/, eol);
  const models = before.model;
  if (models !== undefined && (typeof models !== "object" || models === null || Array.isArray(models))) {
    throw new ConfigFileError(path, `"model" no es una tabla`);
  }
  const expected = { ...before, model: { ...(models as Record<string, unknown> | undefined), [MODEL_KEY]: table } };
  let after: unknown;
  try {
    after = parse(result);
  } catch {
    after = undefined;
  }
  if (!isDeepStrictEqual(plain(after), plain(expected))) throw new ConfigFileError(path, "no pude agregar el modelo sin cambiar otras partes");
  return result;
}

/** Grok Build (xAI) with a Clabe402 custom model over Chat Completions, started with `--model clabe402`. */
export const grok: AgentAdapter = {
  id: "grok",
  name: "Grok Build",
  interface: "chat_completions",
  bin: "grok",
  binEnv: "CLABE402_GROK_BIN",
  docs: "https://docs.grok.com/build",
  install: (platform) => platform === "win32"
    ? ["irm https://x.ai/cli/unified/install.ps1 | iex", "npm install -g @xai-official/grok"]
    : ["curl -fsSL https://x.ai/cli/unified/install.sh | bash", "npm install -g @xai-official/grok"],
  configFiles: (env) => [grokConfigPath(env)],
  async prepare({ gateway, apiKey, model, args, env }, binPath) {
    const path = grokConfigPath(env);
    const text = await readIfExists(path);
    const change = await updateFile(path, upsertModel(text, path, modelTable(gateway, model)), text);
    return {
      changes: [change],
      launch: { bin: binPath, args: ["--model", MODEL_KEY, ...args], env: { ...env, CLABE402_API_KEY: apiKey } },
    };
  },
};
