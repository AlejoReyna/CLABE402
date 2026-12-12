import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CLAUDE_TOOLS, PROVIDER_SWITCHES, claudeEnv } from "../claude.js";
import type { AgentAdapter } from "./types.js";

/**
 * Settings for this session only (`claude --settings <file>`). They win over the user's own settings while
 * Claude Code runs, so a Bedrock or Vertex switch in ~/.claude/settings.json cannot send the session elsewhere.
 * No secret goes in here: the token stays in the child's environment.
 */
export function sessionSettings(gateway: string, model: string) {
  return {
    env: {
      ANTHROPIC_BASE_URL: gateway,
      ANTHROPIC_MODEL: model,
      ANTHROPIC_API_KEY: "",
      ...Object.fromEntries(PROVIDER_SWITCHES.map((name) => [name, ""])),
    },
  };
}

/** Claude Code over Anthropic Messages. Nothing persistent changes: environment and a temp settings file. */
export const claude: AgentAdapter = {
  id: "claude",
  name: "Claude Code",
  interface: "messages",
  bin: "claude",
  binEnv: "CLABE402_CLAUDE_BIN",
  docs: "https://code.claude.com/docs/en/setup",
  install: () => ["npm install -g @anthropic-ai/claude-code"],
  configFiles: () => [],
  async prepare({ gateway, apiKey, model, args, env }, binPath) {
    const dir = await mkdtemp(join(tmpdir(), "clabe402-claude-"));
    const settings = join(dir, "settings.json");
    await writeFile(settings, JSON.stringify(sessionSettings(gateway, model.id), null, 2), { mode: 0o600 });
    // The user's own --tools wins; otherwise the core coding tools, which keep the prompt inside small windows.
    const tools = args.some((arg) => arg === "--tools" || arg.startsWith("--tools=")) ? [] : ["--tools", CLAUDE_TOOLS];
    return {
      changes: [],
      launch: {
        bin: binPath,
        args: ["--settings", settings, ...tools, ...args],
        env: claudeEnv(gateway, apiKey, model.contextWindow, model.id, model.maxOutputTokens, env),
      },
      cleanup: () => rm(dir, { recursive: true, force: true }),
    };
  },
};
