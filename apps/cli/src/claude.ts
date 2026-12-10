import { spawn } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_MODEL, type Session } from "./codex.js";

/**
 * Claude Code against Clabe402. Claude Code speaks Anthropic Messages (POST /v1/messages) when ANTHROPIC_BASE_URL
 * points at the gateway. With every built-in tool it sends ~56k characters (~16k tokens) before the first word,
 * which fills the GPU's 16k window; limiting it to the core coding tools brings that to ~20k characters.
 */
export const CLAUDE_TOOLS = "Bash,Read,Edit,Write,Glob,Grep";

export function claudeEnv(gatewayUrl: string, apiKey: string, contextWindow: number, model = DEFAULT_MODEL) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ANTHROPIC_BASE_URL: gatewayUrl,
    ANTHROPIC_AUTH_TOKEN: apiKey,
    ANTHROPIC_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model,
    ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    CLAUDE_CODE_SUBAGENT_MODEL: model,
    // The model id is not a Claude id, so Claude Code would assume 1M tokens and never compact in time.
    CLAUDE_CODE_MAX_CONTEXT_TOKENS: String(contextWindow),
    // Claude Code reserves room for its default 32k-token answer; the gateway caps answers at 4096 anyway.
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: "4096",
  };
  // An Anthropic key in the environment would win over the gateway token.
  delete env.ANTHROPIC_API_KEY;
  return env;
}

function claudeHome() {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

/** Claude Code keeps each conversation as ~/.claude/projects/<cwd with / and . as ->/<session>.jsonl. */
export function projectDir(cwd: string) {
  return join(claudeHome(), "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part: { type?: string; text?: unknown; content?: unknown }) =>
    part?.type === "text" && typeof part.text === "string" ? part.text
      : part?.type === "tool_result" ? textOf(part.content) : "").filter(Boolean).join("\n");
}

export function parseClaudeTranscript(raw: string): Omit<Session, "path"> {
  let id = "";
  let cwd = "";
  const items: Session["items"] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    let record: { type?: string; sessionId?: string; cwd?: string; isSidechain?: boolean; isMeta?: boolean;
      message?: { content?: unknown } };
    try {
      record = JSON.parse(line) as typeof record;
    } catch {
      continue;
    }
    if (record.sessionId) id = record.sessionId;
    if (record.cwd) cwd = record.cwd;
    if (record.isSidechain || record.isMeta || !record.message) continue;
    const content = record.message.content;
    if (record.type === "user") {
      const blocks = Array.isArray(content) ? content as { type?: string }[] : [];
      if (blocks.some((block) => block.type === "tool_result")) {
        items.push({ kind: "output", text: textOf(content) });
        continue;
      }
      const text = textOf(content).trim();
      // Claude Code stores command echoes and reminders as user entries wrapped in tags.
      if (text && !text.startsWith("<")) items.push({ kind: "user", text });
    } else if (record.type === "assistant" && Array.isArray(content)) {
      for (const block of content as { type?: string; text?: string; name?: string; input?: unknown }[]) {
        if (block.type === "text" && block.text?.trim()) items.push({ kind: "assistant", text: block.text.trim() });
        if (block.type === "tool_use") items.push({ kind: "tool", text: `${block.name ?? "tool"} ${JSON.stringify(block.input ?? {})}` });
      }
    }
  }
  return { id, cwd, provider: "", items, chars: items.reduce((sum, item) => sum + item.text.length, 0) };
}

/** The conversation `claude --continue` would open: the newest transcript of this folder. */
export async function lastClaudeSession(cwd = process.cwd()): Promise<Session | null> {
  const dir = projectDir(cwd);
  let files: string[] = [];
  try {
    files = (await readdir(dir)).filter((name) => name.endsWith(".jsonl")).map((name) => join(dir, name));
  } catch {
    // Folder names with other characters may be encoded differently; fall back to matching the recorded cwd.
    const projects = join(claudeHome(), "projects");
    for (const name of await readdir(projects).catch(() => [] as string[])) {
      for (const file of await readdir(join(projects, name)).catch(() => [] as string[])) {
        if (file.endsWith(".jsonl")) files.push(join(projects, name, file));
      }
    }
  }
  const dated = await Promise.all(files.map(async (path) => ({ path, mtime: (await stat(path)).mtimeMs })));
  dated.sort((a, b) => b.mtime - a.mtime);
  for (const { path } of dated.slice(0, 50)) {
    const parsed = parseClaudeTranscript(await readFile(path, "utf8").catch(() => ""));
    if ((!parsed.cwd || parsed.cwd === cwd) && parsed.items.some((item) => item.kind === "user")) return { path, ...parsed };
  }
  return null;
}

/** Claude Code's own instructions and the six tools above take ~6k tokens per request. */
export function claudeFits(session: Session, contextWindow: number) {
  const overheadTokens = 6_000;
  const estimated = Math.ceil(session.chars / 3.5);
  return { estimated, fits: estimated + overheadTokens < contextWindow * 0.8 };
}

export function launchClaude(args: string[], env: NodeJS.ProcessEnv) {
  const bin = process.env.CLABE402_CLAUDE_BIN ?? "claude";
  return new Promise<number>((resolve, reject) => {
    const child = spawn(bin, ["--tools", CLAUDE_TOOLS, ...args], { stdio: "inherit", env });
    child.on("error", (error) => reject(error));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}
