import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { readIfExists, updateFile } from "./fsutil.js";

export const PROFILE = "clabe402";

export function codexHome(env: NodeJS.ProcessEnv = process.env) {
  return env.CODEX_HOME ?? join(homedir(), ".codex");
}

/** TOML basic string (the model id and URL come from the gateway: escape them, never paste them raw). */
const tomlString = (value: string) => JSON.stringify(value);

/**
 * Codex 0.134+ reads a profile from $CODEX_HOME/<name>.config.toml (`codex --profile <name>`); the old
 * [profiles.<name>] tables in config.toml are ignored. The provider lives in the same file, so the user's
 * own config.toml (and their usual provider) is never touched. The key is not in the file: Codex reads it
 * from CLABE402_API_KEY, which only the child process gets.
 */
export function profileToml(gatewayUrl: string, model: string, contextWindow: number) {
  return `# Perfil de Codex para Clabe402 (modelos abiertos, saldo en MXN con CoDi). Lo escribe \`clabe402 codex\`.
# Úsalo con: clabe402 codex   o   clabe402 seguir
model = ${tomlString(model)}
model_provider = "${PROFILE}"
# Ventana del modelo según el catálogo del gateway. Codex compacta antes de pasarse.
model_context_window = ${Math.floor(contextWindow)}
model_auto_compact_token_limit = ${Math.floor(contextWindow * 0.75)}

[model_providers.${PROFILE}]
name = "Clabe402"
base_url = ${tomlString(gatewayUrl + "/v1")}
env_key = "CLABE402_API_KEY"
wire_api = "responses"
# El primer pedido tras prender la GPU puede tardar; no cortar antes de 10 min.
stream_idle_timeout_ms = 600000
request_max_retries = 2
`;
}

export function profilePath(env: NodeJS.ProcessEnv = process.env) {
  return join(codexHome(env), PROFILE + ".config.toml");
}

/** Writes the clabe402 profile only when it changes, backing up the previous one. Idempotent. */
export async function writeProfile(gatewayUrl: string, model: string, contextWindow: number, env: NodeJS.ProcessEnv = process.env) {
  const path = profilePath(env);
  return updateFile(path, profileToml(gatewayUrl, model, contextWindow), await readIfExists(path));
}

type Item = { kind: "user" | "assistant" | "tool" | "output"; text: string };
export type Session = { id: string; path: string; cwd: string; provider: string; items: Item[]; chars: number };

async function rollouts(dir: string): Promise<string[]> {
  const found: string[] = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await rollouts(path));
    else if (entry.name.startsWith("rollout-") && entry.name.endsWith(".jsonl")) found.push(path);
  }
  return found;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { text?: unknown }) => typeof part?.text === "string" ? part.text : "").join("\n");
}

/** Reads a Codex rollout (JSONL). Only what the model would need to carry on: no system or developer text. */
export function parseRollout(raw: string) {
  let id = "";
  let cwd = "";
  let provider = "";
  const items: Item[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let record: { type?: string; payload?: Record<string, unknown> };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    const payload = record.payload ?? {};
    if (record.type === "session_meta") {
      id = String(payload.id ?? payload.session_id ?? "");
      cwd = String(payload.cwd ?? "");
      provider = String(payload.model_provider ?? "");
    }
    if (record.type !== "response_item") continue;
    const type = payload.type;
    if (type === "message" && payload.role === "user") {
      const text = textOf(payload.content).trim();
      // Codex injects context as user messages wrapped in tags (<environment_context>, <user_instructions>…).
      if (text && !text.startsWith("<") && !text.startsWith("# AGENTS.md")) items.push({ kind: "user", text });
    } else if (type === "message" && payload.role === "assistant") {
      const text = textOf(payload.content).trim();
      if (text) items.push({ kind: "assistant", text });
    } else if (type === "function_call" || type === "custom_tool_call" || type === "local_shell_call") {
      const args = String(payload.arguments ?? payload.input ?? JSON.stringify(payload.action ?? ""));
      items.push({ kind: "tool", text: `${String(payload.name ?? type)} ${args}` });
    } else if (type === "function_call_output" || type === "custom_tool_call_output") {
      const output = payload.output;
      items.push({ kind: "output", text: typeof output === "string" ? output : textOf(output) || JSON.stringify(output ?? "") });
    }
  }
  return { id, cwd, provider, items, chars: items.reduce((sum, item) => sum + item.text.length, 0) };
}

/** The session `codex resume --last` would open: the newest rollout whose cwd is this folder. */
export async function lastSession(cwd = process.cwd()): Promise<Session | null> {
  const files = await rollouts(join(codexHome(), "sessions"));
  const dated = await Promise.all(files.map(async (path) => ({ path, mtime: (await stat(path)).mtimeMs })));
  dated.sort((a, b) => b.mtime - a.mtime);
  for (const { path } of dated.slice(0, 200)) {
    const head = (await readFile(path, "utf8").catch(() => "")).split("\n", 1)[0] ?? "";
    if (!head.includes('"session_meta"')) continue;
    const parsed = parseRollout(await readFile(path, "utf8"));
    if (parsed.cwd === cwd && parsed.items.some((item) => item.kind === "user")) return { path, ...parsed };
  }
  return null;
}

const clip = (text: string, max: number) => text.length <= max ? text : text.slice(0, max - 1) + "…";

/**
 * A short brief for a fresh Codex session when the old one does not fit the GPU's context window.
 * Keeps the first ask, later asks, the last steps and the last answer; the repo itself holds the rest.
 */
export function handoffPrompt(session: Session, budget = 6_000) {
  const users = session.items.filter((item) => item.kind === "user").map((item) => item.text);
  const steps = session.items.filter((item) => item.kind === "tool").map((item) => clip(item.text.replace(/\s+/g, " "), 220));
  const lastAnswer = [...session.items].reverse().find((item) => item.kind === "assistant")?.text ?? "";
  const parts = [
    "Retoma una tarea que se quedó a medias en esta misma carpeta. La venía haciendo otro modelo y se le acabó la cuota.",
    "Antes de cambiar nada, revisa `git status` y `git diff` para ver lo que ya está hecho, y no repitas trabajo.",
    "",
    "## Lo que pidió el usuario",
    clip(users[0] ?? "", 1_800),
    ...(users.length > 1 ? ["", "## Indicaciones posteriores", ...users.slice(1).slice(-4).map((text) => "- " + clip(text.replace(/\s+/g, " "), 400))] : []),
    ...(steps.length ? ["", "## Últimos pasos que diste", ...steps.slice(-8).map((step) => "- " + step)] : []),
    ...(lastAnswer ? ["", "## Tu último mensaje", clip(lastAnswer, 1_200)] : []),
    "",
    "Sigue desde donde te quedaste y termina la tarea.",
  ];
  return clip(parts.join("\n"), budget);
}

/** Codex resends the whole history plus ~8k tokens of its own instructions and tools on every request. */
export function fitsWindow(session: Session, contextWindow = 16_384) {
  const codexOverheadTokens = 8_500;
  const estimated = Math.ceil(session.chars / 3.5);
  return { estimated, fits: estimated + codexOverheadTokens < contextWindow * 0.8 };
}
