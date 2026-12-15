import { antigravity } from "./antigravity.js";
import { claude } from "./claude.js";
import { codex } from "./codex.js";
import { grok } from "./grok.js";
import { opencode } from "./opencode.js";
import type { AgentAdapter, AgentId } from "./types.js";

/** In the order the menu and the web page show them. */
export const agents: AgentAdapter[] = [codex, claude, opencode, grok, antigravity];

const aliases: Record<string, AgentId> = {
  codex: "codex", claude: "claude", "claude-code": "claude", opencode: "opencode", grok: "grok", "grok-build": "grok",
  antigravity: "antigravity", agy: "antigravity",
};

export function findAgent(name: string): AgentAdapter | undefined {
  const id = aliases[name.toLowerCase()];
  return id ? agents.find((agent) => agent.id === id) : undefined;
}

export type { AgentAdapter, AgentId } from "./types.js";
