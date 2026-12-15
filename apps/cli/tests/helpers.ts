import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const main = fileURLToPath(new URL("../src/main.ts", import.meta.url));
export const KEY = "sk-refill-" + "a".repeat(43);
export const TERMINAL_KEY = "sk-refill-" + "t".repeat(43);

/**
 * A stand-in for the Clabe402 gateway with the endpoints the CLI uses. Test double: it never charges, never
 * starts a GPU and never talks to the network beyond localhost.
 */
export async function fakeGateway() {
  const state = {
    keys: new Map<string, { handle: string; balance: string; source: "browser" | "terminal" }>([[KEY, { handle: "ana", balance: "20.000000", source: "browser" }]]),
    models: [
      { id: "modelo-a", label: "Modelo A", context_length: 32768, max_output_tokens: 2048, default: true, interfaces: ["chat_completions", "responses", "messages"] },
      { id: "modelo-b", label: "Modelo B", always_on: true },
    ] as Record<string, unknown>[],
    gpu: "ready",
    warmups: 0,
    warmupReadyAfter: 0,
    vouchers: new Map([["RFL-BUEN-OCOD-IGO1", { handle: "voucher", balance: "5.000000" }]]),
    device: { status: "pending" as "pending" | "approved" | "denied" | "expired" | "consumed" | "cancelled", polls: 0, approveAfter: 2, deny: false, expire: false },
    revoked: [] as string[],
    requests: [] as { method: string; path: string; body: unknown; auth?: string }[],
  };
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const error = (res: ServerResponse, status: number, code: string, message = code) => json(res, status, { error: { code, message } });
  const server = createServer(async (req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const body = text ? JSON.parse(text) as Record<string, string> : {};
    const auth = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
    const path = (req.url ?? "").split("?")[0]!;
    state.requests.push({ method: req.method ?? "GET", path, body, ...(auth ? { auth } : {}) });
    const account = auth ? state.keys.get(auth) : undefined;
    if (path === "/health") return json(res, 200, { ok: true });
    if (path === "/v1/models") return json(res, 200, { object: "list", data: state.models });
    if (path === "/v1/gpu/status") return json(res, 200, { state: state.gpu, checked_at: new Date().toISOString() });
    if (path === "/v1/public/config") return json(res, 200, { allow_test_cent: false, cli_npx: false, email_login: true });
    if (path === "/v1/auth/email/request-code") {
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!email.includes("@")) return error(res, 400, "invalid_email", "Escribe un correo válido.");
      return json(res, 202, { sent: true, email_masked: `${email[0]}***@${email.split("@")[1]}`, expires_in_minutes: 10 });
    }
    if (path === "/v1/auth/email/verify-code") {
      if (body.code !== "123456") return error(res, 401, "invalid_code", "Código inválido o vencido.");
      const key = "sk-refill-" + "e".repeat(43);
      state.keys.set(key, { handle: "juez", balance: "0.000000", source: "browser" });
      return json(res, 201, { api_key: key, handle: "juez", balance_mxn: "0.000000", created: true });
    }
    if (path === "/v1/vouchers/redeem") {
      const voucher = state.vouchers.get(body.code ?? "");
      if (!voucher) return error(res, 404, "voucher_not_found", "Ese voucher no existe.");
      const key = "sk-refill-" + "v".repeat(43);
      state.keys.set(key, { ...voucher, source: "browser" });
      return json(res, 201, { api_key: key, handle: voucher.handle, balance_mxn: voucher.balance });
    }
    if (path === "/v1/device/authorize") {
      return json(res, 201, { device_code: "d".repeat(43), user_code: "BCDF-GHJK", verification_uri: "http://evil.example/x", expires_in: 300, interval: 1 });
    }
    if (path === "/v1/device/cancel") {
      state.device.status = "cancelled";
      return json(res, 200, { ok: true });
    }
    if (path === "/v1/device/token") {
      state.device.polls++;
      if (state.device.status === "cancelled" || state.device.status === "consumed") return error(res, 400, "expired_token");
      if (state.device.expire) return error(res, 400, "expired_token");
      if (state.device.deny) return error(res, 400, "access_denied");
      if (state.device.polls < state.device.approveAfter) return error(res, 400, "authorization_pending");
      state.device.status = "consumed";
      state.keys.set(TERMINAL_KEY, { handle: "ana", balance: "20.000000", source: "terminal" });
      return json(res, 200, { api_key: TERMINAL_KEY, handle: "ana", balance_mxn: "20.000000" });
    }
    if (!account) return error(res, 401, "invalid_api_key", "Proporciona una clave válida de Clabe402.");
    if (path === "/v1/account/balance") {
      return json(res, 200, { handle: account.handle, balance_mxn: account.balance, event_cursor: "0", pending_charge: null });
    }
    if (path === "/v1/account/usage/today") {
      return json(res, 200, {
        total_mxn: "0.125000",
        models: [{ model: "gemma-4-26b", requests: 3, prompt_tokens: 2400, completion_tokens: 650, cost_mxn: "0.125000" }],
      });
    }
    if (path === "/v1/warmup") {
      state.warmups++;
      const ready = state.warmups > state.warmupReadyAfter;
      if (ready) state.gpu = "ready";
      return json(res, 200, { status: ready ? "ready" : "warming", model: "modelo-a", checked_at: new Date(Date.now() + 1000).toISOString() });
    }
    if (path === "/v1/account/keys/current/revoke") {
      if (account.source !== "terminal") return error(res, 409, "not_terminal_key");
      state.revoked.push(auth!);
      state.keys.delete(auth!);
      return json(res, 200, { revoked: true });
    }
    return error(res, 404, "not_found");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}`, state, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

/** A fake coding agent: records argv, the variables we care about and its folder, then exits with FAKE_EXIT. */
const agentScript = `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "--version") { console.log("fake " + (process.env.FAKE_VERSION || "2.5.1")); process.exit(0); }
const pick = (prefixes) => Object.fromEntries(Object.entries(process.env).filter(([k]) => prefixes.some((p) => k.startsWith(p))));
const record = () => fs.writeFileSync(process.env.FAKE_OUT, JSON.stringify({
  argv: process.argv.slice(2), cwd: process.cwd(), env: pick(["CLABE402_", "ANTHROPIC_", "CLAUDE_CODE_", "OPENAI_"]),
  settings: (() => { const i = process.argv.indexOf("--settings"); return i > 0 ? fs.readFileSync(process.argv[i + 1], "utf8") : null; })(),
}));
record();
if (process.env.FAKE_HOLD) {
  process.on("SIGINT", () => { fs.appendFileSync(process.env.FAKE_OUT + ".signals", "SIGINT\\n"); });
  process.on("SIGTERM", () => { fs.appendFileSync(process.env.FAKE_OUT + ".signals", "SIGTERM\\n"); process.exit(143); });
  fs.writeFileSync(process.env.FAKE_OUT + ".ready", "1");
  setTimeout(() => process.exit(Number(process.env.FAKE_EXIT || 0)), Number(process.env.FAKE_HOLD));
} else process.exit(Number(process.env.FAKE_EXIT || 0));
`;

export async function sandbox(agentsInstalled: string[] = ["codex", "claude", "opencode", "grok"]) {
  const root = await mkdtemp(join(tmpdir(), "clabe402-test-"));
  const bin = join(root, "bin");
  await mkdir(bin, { recursive: true });
  for (const name of agentsInstalled) {
    await writeFile(join(bin, name), agentScript);
    await chmod(join(bin, name), 0o755);
  }
  // The fake agents need `node`, but the folder of the Node binary may hold real agents: link only node.
  await symlink(process.execPath, join(bin, "node"));
  const home = join(root, "home");
  await mkdir(home, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    // Only what the CLI needs: nothing from the developer's real environment or config folders.
    PATH: [bin, "/usr/bin", "/bin"].join(":"),
    HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: join(home, ".config"),
    CLABE402_CONFIG_DIR: join(root, "clabe402"), CODEX_HOME: join(home, ".codex"), GROK_HOME: join(home, ".grok"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CLABE402_NO_OPEN: "1", NO_COLOR: "1", CLABE402_GPU_POLL_MS: "20", FAKE_OUT: join(root, "agent.json"),
    TMPDIR: join(root, "tmp"),
  };
  await mkdir(env.TMPDIR!, { recursive: true });
  return { root, bin, home, env, out: env.FAKE_OUT! };
}

export function cli(args: string[], env: NodeJS.ProcessEnv, input?: string) {
  const child = spawn(process.execPath, ["--import", "tsx", main, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.on("data", (chunk) => out += chunk);
  if (input !== undefined) child.stdin.end(input);
  else child.stdin.end();
  const done = new Promise<{ code: number | null; out: string }>((resolve) => child.on("exit", (code) => resolve({ code, out })));
  return { child, done, output: () => out };
}

export async function saveConfig(env: NodeJS.ProcessEnv, config: Record<string, unknown>) {
  await mkdir(env.CLABE402_CONFIG_DIR!, { recursive: true });
  await writeFile(join(env.CLABE402_CONFIG_DIR!, "config.json"), JSON.stringify(config));
}
