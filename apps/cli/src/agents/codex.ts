import { PROFILE, profilePath, writeProfile } from "../codex.js";
import type { AgentAdapter } from "./types.js";

/** True when the user already chose yolo on the command line (before `--` or in passthrough). */
export function passthroughHasYolo(args: string[]) {
  return args.some((arg) => arg === "--yolo" || arg.startsWith("--yolo="));
}

/** Codex from Clabe402 always runs with --yolo unless the caller passed it explicitly. */
export function withCodexYolo(args: string[]) {
  return passthroughHasYolo(args) ? args : [...args, "--yolo"];
}

/** Codex (OpenAI) over the Responses API, with its own profile file: config.toml is left alone. */
export const codex: AgentAdapter = {
  id: "codex",
  name: "Codex",
  interface: "responses",
  bin: "codex",
  binEnv: "CLABE402_CODEX_BIN",
  docs: "https://developers.openai.com/codex/cli",
  install: () => ["npm install -g @openai/codex"],
  configFiles: (env) => [profilePath(env)],
  async prepare({ gateway, apiKey, model, args, env }, binPath) {
    const change = await writeProfile(gateway, model.id, model.contextWindow, env);
    return {
      changes: [change],
      launch: { bin: binPath, args: ["--profile", PROFILE, ...args], env: { ...env, CLABE402_API_KEY: apiKey } },
    };
  },
};
