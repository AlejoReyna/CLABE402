import type { AgentInterface, ModelInfo } from "../catalog.js";
import type { FileChange } from "../fsutil.js";
import type { Launch } from "../launch.js";

export type AgentId = "codex" | "claude" | "opencode" | "grok" | "antigravity";

export type AgentContext = {
  /** Gateway origin, without /v1. */
  gateway: string;
  /** The terminal's Clabe402 key. Adapters pass it only in the child's environment, never in files or argv. */
  apiKey: string;
  model: ModelInfo;
  /** Extra arguments the user typed after the agent's name; passed through untouched. */
  args: string[];
  /** Environment to start from (process.env); adapters return a copy, never change it. */
  env: NodeJS.ProcessEnv;
  /** Installed version (`<bin> --version`), when it could be read. */
  version?: string;
};

export type Prepared = {
  launch: Launch;
  /** Persistent files written (each one backed up first when it existed and changed). */
  changes: FileChange[];
  /** Removes per-session files (temp settings). Runs after the agent exits, also on errors. */
  cleanup?: () => Promise<void>;
  notes?: string[];
};

/** One module per app. Same steps for all: find it, prepare its config, start it, clean up after it. */
export interface AgentAdapter {
  id: AgentId;
  name: string;
  /** The gateway API this app speaks. */
  interface: AgentInterface;
  /** Executable name and the env var that overrides it (tests and unusual installs). */
  bin: string;
  binEnv: string;
  docs: string;
  /** Official install instructions for this OS. Shown, never run. */
  install(platform: NodeJS.Platform): string[];
  /** Config files this adapter may touch, for `clabe402 doctor`. */
  configFiles(env: NodeJS.ProcessEnv): string[];
  prepare(context: AgentContext, binPath: string): Promise<Prepared>;
  /**
   * Set when the app cannot talk to the gateway yet. The CLI shows these lines instead of configuring or
   * starting it: no session, no balance check, no GPU and no file is touched.
   */
  unsupported?: string[];
}
