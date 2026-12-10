import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Production gateway. Override with CLABE402_URL or `clabe402 login --url`. */
export const DEFAULT_URL = "https://refillmx.13ehd3g5k2pqt.us-east-2.cs.amazonlightsail.com";

export type Settings = {
  /** Gateway origin, without /v1. */
  url: string;
  api_key?: string;
  /** 10-digit phone for CoDi push requests. Stays on this computer. */
  phone?: string;
  /** The GPU's context window in tokens (vLLM --max-model-len). */
  context_window: number;
};

export function configPath() {
  const base = process.env.CLABE402_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "clabe402");
  return join(base, "config.json");
}

export async function loadSettings(): Promise<Settings> {
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(await readFile(configPath(), "utf8")) as Partial<Settings>;
  } catch {
    // First run: nothing saved yet.
  }
  return {
    url: (process.env.CLABE402_URL ?? saved.url ?? DEFAULT_URL).replace(/\/+$/, "").replace(/\/v1$/, ""),
    api_key: process.env.CLABE402_API_KEY ?? saved.api_key,
    phone: process.env.CLABE402_PHONE ?? saved.phone,
    context_window: Number(process.env.CLABE402_CONTEXT ?? saved.context_window ?? 16_384),
  };
}

/** Saves only what was stored before plus the changes; env overrides are never written to disk. */
export async function saveSettings(changes: Partial<Settings>) {
  const path = configPath();
  let saved: Partial<Settings> = {};
  try {
    saved = JSON.parse(await readFile(path, "utf8")) as Partial<Settings>;
  } catch {
    // New file.
  }
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, JSON.stringify({ ...saved, ...changes }, null, 2) + "\n", { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}
