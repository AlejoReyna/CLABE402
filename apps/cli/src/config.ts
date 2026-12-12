import { chmod, mkdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { atomicWrite } from "./fsutil.js";

/** Production gateway. Override with CLABE402_URL or `clabe402 login --url`. */
export const DEFAULT_URL = "https://refillmx.13ehd3g5k2pqt.us-east-2.cs.amazonlightsail.com";

/** How the saved key was obtained. Only a "device" key is this terminal's own, so only it is revoked on logout. */
export type CredentialSource = "device" | "voucher" | "api_key" | "codi" | "demo";

export type Settings = {
  /** Gateway origin, without /v1. */
  url: string;
  api_key?: string;
  credential_source?: CredentialSource;
  /** True when the key comes from CLABE402_API_KEY: it is never written to disk or revoked. */
  key_from_env?: boolean;
  /** 10-digit phone for CoDi push requests. Stays on this computer. */
  phone?: string;
  /** Context window to assume when the gateway's catalog does not say (vLLM --max-model-len). */
  context_window: number;
  /** Model chosen with `clabe402 modelos --usar ID`; the gateway's default when absent. */
  model?: string;
};

type Saved = Partial<Omit<Settings, "key_from_env">>;

export function configPath() {
  const base = process.env.CLABE402_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "clabe402");
  return join(base, "config.json");
}

async function readSaved(): Promise<Saved> {
  try {
    const parsed = JSON.parse(await readFile(configPath(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Saved : {};
  } catch {
    // First run (or an unreadable file): nothing saved yet.
    return {};
  }
}

/**
 * Settings saved by any version of the CLI (url, api_key, phone, context_window) keep working: new fields
 * are optional and an older file simply has none of them.
 */
export async function loadSettings(): Promise<Settings> {
  const saved = await readSaved();
  const envKey = process.env.CLABE402_API_KEY;
  return {
    url: (process.env.CLABE402_URL ?? saved.url ?? DEFAULT_URL).replace(/\/+$/, "").replace(/\/v1$/, ""),
    ...(envKey ? { api_key: envKey, key_from_env: true } : saved.api_key ? { api_key: saved.api_key } : {}),
    ...(!envKey && saved.credential_source ? { credential_source: saved.credential_source } : {}),
    ...(process.env.CLABE402_PHONE ?? saved.phone ? { phone: process.env.CLABE402_PHONE ?? saved.phone } : {}),
    context_window: Number(process.env.CLABE402_CONTEXT ?? saved.context_window ?? 16_384),
    ...(process.env.CLABE402_MODEL ?? saved.model ? { model: process.env.CLABE402_MODEL ?? saved.model } : {}),
  };
}

/** Saves only what was stored before plus the changes; env overrides are never written to disk. */
export async function saveSettings(changes: Saved, remove: (keyof Saved)[] = []) {
  const path = configPath();
  const next: Saved = { ...await readSaved(), ...changes };
  for (const key of remove) delete next[key];
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await atomicWrite(path, JSON.stringify(next, null, 2) + "\n", 0o600);
  await chmod(path, 0o600);
  return path;
}

/** Forgets the saved key on this computer (logout). The URL, phone and preferences stay. */
export function forgetCredentials() {
  return saveSettings({}, ["api_key", "credential_source"]);
}
