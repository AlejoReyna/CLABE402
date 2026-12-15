import assert from "node:assert/strict";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { KEY, TERMINAL_KEY, cli, fakeGateway, sandbox, saveConfig } from "./helpers.js";

type Recorded = { argv: string[]; cwd: string; env: Record<string, string>; settings: string | null };
const recorded = async (path: string) => JSON.parse(await readFile(path, "utf8")) as Recorded;
const exists = (path: string) => readFile(path).then(() => true, () => false);

async function setup(agents?: string[]) {
  const gateway = await fakeGateway();
  const box = await sandbox(agents);
  box.env.CLABE402_URL = gateway.url;
  return { gateway, box };
}

test("--version, --help and no arguments without a terminal print and exit 0", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  const version = await cli(["--version"], box.env).done;
  assert.equal(version.code, 0);
  assert.match(version.out.trim(), /^\d+\.\d+\.\d+$/);
  const help = await cli(["--help"], box.env).done;
  assert.match(help.out, /clabe402 codex\|claude\|opencode\|grok/);
  assert.match(help.out, /clabe402 antigravity/);
  assert.match(help.out, /clabe402 seguir \[--claude\]/);
  const bare = await cli([], box.env).done;
  assert.equal(bare.code, 0);
  assert.match(bare.out, /clabe402 logout/);
  assert.equal(gateway.state.requests.length, 0, "help talks to nobody");
});

test("clabe402 antigravity explains why it cannot connect yet and touches nothing", async (t) => {
  for (const installed of [false, true]) {
    const { gateway, box } = await setup(installed ? ["agy"] : []);
    t.after(gateway.close);
    await saveConfig(box.env, { url: gateway.url, api_key: KEY });
    const run = await cli(["antigravity"], box.env).done;
    assert.equal(run.code, 1, run.out);
    assert.match(run.out, /Antigravity todavía no se puede conectar a Clabe402/);
    assert.match(run.out, /API\s+de Gemini/);
    assert.match(run.out, /antigravity\.google/);
    assert.equal(/No lo encontré instalado/.test(run.out), !installed);
    assert.equal(await exists(box.out), false, "agy never starts");
    assert.equal(gateway.state.requests.length, 0, "no balance, catalog or GPU call");
    assert.equal(await exists(join(box.home, ".gemini")), false, "its settings are not touched");
  }
});

test("clabe402 seguir --modelo: uses that model, and one that runs elsewhere does not wake the GPU", async (t) => {
  const { gateway, box } = await setup(["codex"]);
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  gateway.state.gpu = "stopped";
  const run = await cli(["seguir", "--modelo", "modelo-b"], box.env).done;
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /Abriendo Codex con el perfil clabe402/);
  assert.match(await readFile(join(box.env.CODEX_HOME!, "clabe402.config.toml"), "utf8"), /model = "modelo-b"/);
  assert.equal(gateway.state.warmups, 0);
});

test("a missing app shows official install steps before any config or credential is touched", async (t) => {
  const { gateway, box } = await setup([]);
  t.after(gateway.close);
  for (const [agent, install] of [["codex", "npm install -g @openai/codex"], ["claude", "npm install -g @anthropic-ai/claude-code"],
    ["opencode", "opencode.ai/v2/install"], ["grok", "x.ai/cli/unified/install.sh"]]) {
    const run = await cli([agent!], box.env).done;
    assert.equal(run.code, 4, agent);
    assert.match(run.out, /No encontré/);
    assert.ok(run.out.includes(install!), `${agent} install line`);
    assert.match(run.out, /no instala programas por ti/);
  }
  assert.equal(gateway.state.requests.length, 0, "no session, no catalog, no GPU");
  assert.equal(await exists(join(box.home, ".codex", "clabe402.config.toml")), false);
  assert.equal(await exists(join(box.env.CLABE402_CONFIG_DIR!, "config.json")), false);
});

test("clabe402 codex: reuses the saved session, writes only its profile and passes args and exit code through", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY, phone: "5512341234", context_window: 16384 });
  await mkdir(box.env.CODEX_HOME!, { recursive: true });
  const userConfig = "model = \"gpt-5.5\"\nmodel_provider = \"openai\"\n";
  await writeFile(join(box.env.CODEX_HOME!, "config.toml"), userConfig);
  const run = await cli(["codex", "--modelo", "modelo-a", "exec", "--json", "hola mundo"], { ...box.env, FAKE_EXIT: "7" }).done;
  assert.equal(run.code, 7, run.out);
  assert.match(run.out, /Saldo disponible \$20\.00 MXN/);
  assert.match(run.out, /Iniciando Codex/);
  const agent = await recorded(box.out);
  assert.deepEqual(agent.argv, ["--profile", "clabe402", "exec", "--json", "hola mundo"]);
  assert.equal(agent.env.CLABE402_API_KEY, KEY, "the key goes in the child's environment");
  assert.ok(!agent.argv.join(" ").includes("sk-refill"), "never in argv");
  assert.ok(!run.out.includes(KEY), "never printed");
  const profile = await readFile(join(box.env.CODEX_HOME!, "clabe402.config.toml"), "utf8");
  assert.match(profile, /model = "modelo-a"/);
  assert.match(profile, /model_context_window = 32768/, "window from the catalog");
  assert.ok(!profile.includes("sk-refill"));
  assert.equal(await readFile(join(box.env.CODEX_HOME!, "config.toml"), "utf8"), userConfig, "the user's provider is untouched");
  assert.equal(gateway.state.warmups, 0, "the GPU was already ready");

  // Second run, catalog changed: profile updated with a backup; same content again: nothing written.
  gateway.state.models = [{ id: "modelo-nuevo", label: "Nuevo", context_length: 65536, default: true }];
  assert.equal((await cli(["codex"], box.env).done).code, 0);
  assert.match(await readFile(join(box.env.CODEX_HOME!, "clabe402.config.toml"), "utf8"), /model = "modelo-nuevo"/);
  const backups = (await readdir(box.env.CODEX_HOME!)).filter((name) => name.includes("clabe402-backup-"));
  assert.equal(backups.length, 1);
  assert.equal((await cli(["codex"], box.env).done).code, 0);
  assert.equal((await readdir(box.env.CODEX_HOME!)).filter((name) => name.includes("clabe402-backup-")).length, 1, "idempotent");
});

test("clabe402 claude: only the child's environment and a temp settings file without secrets", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY, context_window: 16384 });
  const run = await cli(["claude", "--", "--resume", "abc"], { ...box.env, ANTHROPIC_API_KEY: "sk-ant-propia", CLAUDE_CODE_USE_BEDROCK: "1" }).done;
  assert.equal(run.code, 0, run.out);
  const agent = await recorded(box.out);
  assert.deepEqual(agent.argv.slice(2), ["--tools", "Bash,Read,Edit,Write,Glob,Grep", "--resume", "abc"]);
  assert.equal(agent.argv[0], "--settings");
  assert.equal(agent.env.ANTHROPIC_AUTH_TOKEN, KEY);
  assert.equal(agent.env.ANTHROPIC_BASE_URL, gateway.url);
  assert.equal(agent.env.ANTHROPIC_MODEL, "modelo-a");
  assert.equal(agent.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, "32768");
  assert.equal(agent.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "2048");
  assert.equal(agent.env.ANTHROPIC_API_KEY, undefined, "the user's own Anthropic key is not used");
  assert.equal(agent.env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.ok(agent.settings && !agent.settings.includes("sk-refill"), "the settings file holds no key");
  assert.equal(JSON.parse(agent.settings!).env.CLAUDE_CODE_USE_BEDROCK, "");
  assert.equal(await exists(agent.argv[1]!), false, "the temp settings file is removed after the session");
  assert.equal(await exists(join(box.home, ".claude")), false, "no persistent Claude Code change");
});

test("clabe402 opencode: adds only the Clabe402 provider, keeps comments and other providers, idempotent", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  const dir = join(box.home, ".config", "opencode");
  await mkdir(dir, { recursive: true });
  const original = `{
  // mi configuración
  "$schema": "https://opencode.ai/config.json",
  "model": "anthropic/claude-sonnet-5-5",
  "providers": {
    "otro": { "name": "Otro" }, // no tocar
  },
}
`;
  await writeFile(join(dir, "opencode.jsonc"), original);
  const run = await cli(["opencode"], box.env).done;
  assert.equal(run.code, 0, run.out);
  const agent = await recorded(box.out);
  assert.deepEqual(agent.argv, ["mini", "--standalone", "--model", "clabe402/modelo-a"]);
  assert.equal(agent.env.CLABE402_API_KEY, KEY);
  const after = await readFile(join(dir, "opencode.jsonc"), "utf8");
  for (const kept of ["// mi configuración", "// no tocar", "\"otro\": { \"name\": \"Otro\" }", "\"model\": \"anthropic/claude-sonnet-5-5\""]) {
    assert.ok(after.includes(kept), kept);
  }
  assert.match(after, /"clabe402"/);
  assert.match(after, /\{env:CLABE402_API_KEY\}/);
  assert.ok(!after.includes("sk-refill"));
  const backup = (await readdir(dir)).find((name) => name.includes("clabe402-backup-"));
  assert.equal(await readFile(join(dir, backup!), "utf8"), original);
  assert.equal((await cli(["opencode"], box.env).done).code, 0);
  assert.equal(await readFile(join(dir, "opencode.jsonc"), "utf8"), after, "second run changes nothing");

  // OpenCode 1.x keeps its own schema.
  await writeFile(join(dir, "opencode.jsonc"), "{}\n");
  assert.equal((await cli(["opencode"], { ...box.env, FAKE_VERSION: "1.19.6" }).done).code, 0);
  assert.deepEqual((await recorded(box.out)).argv, ["--model", "clabe402/modelo-a"]);
  assert.match(await readFile(join(dir, "opencode.jsonc"), "utf8"), /"provider": \{\s*"clabe402"/);
});

test("a config file that does not parse is left as it is and the app does not start", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  await mkdir(box.env.GROK_HOME!, { recursive: true });
  const broken = "[model.mio\nname = \n";
  await writeFile(join(box.env.GROK_HOME!, "config.toml"), broken);
  const run = await cli(["grok"], box.env).done;
  assert.equal(run.code, 1);
  assert.match(run.out, /No modifiqué .*config\.toml/);
  assert.equal(await readFile(join(box.env.GROK_HOME!, "config.toml"), "utf8"), broken);
  assert.equal(await exists(box.out), false, "Grok did not start");
});

test("clabe402 grok: adds [model.clabe402] next to the user's models and starts with it", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  await mkdir(box.env.GROK_HOME!, { recursive: true });
  const original = "# mis modelos\n[model.mio]\nmodel = \"grok-code\"\nname = \"Mío\"\n";
  await writeFile(join(box.env.GROK_HOME!, "config.toml"), original);
  const run = await cli(["grok", "--modelo", "modelo-b"], box.env).done;
  assert.equal(run.code, 0, run.out);
  const agent = await recorded(box.out);
  assert.deepEqual(agent.argv, ["--model", "clabe402"]);
  const after = await readFile(join(box.env.GROK_HOME!, "config.toml"), "utf8");
  assert.ok(after.startsWith(original), "the user's part is unchanged");
  assert.match(after, /\[model\.clabe402\][\s\S]*model = "modelo-b"[\s\S]*env_key = "CLABE402_API_KEY"[\s\S]*api_backend = "chat_completions"/);
  assert.ok(!after.includes("sk-refill"));
  assert.equal(gateway.state.warmups, 0);
});

test("no balance without a terminal: nothing is charged and the app does not start", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  gateway.state.keys.get(KEY)!.balance = "0.000000";
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  const run = await cli(["codex"], box.env).done;
  assert.equal(run.code, 2);
  assert.match(run.out, /clabe402 recargar/);
  assert.equal(await exists(box.out), false);
  assert.ok(!gateway.state.requests.some((r) => r.path.includes("charges")), "no automatic charge");
});

test("GPU starting: shows progress, waits for it, then starts; a timeout does not start the app", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  gateway.state.gpu = "starting";
  gateway.state.warmupReadyAfter = 2;
  const run = await cli(["codex"], box.env).done;
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /estado: starting/);
  assert.match(run.out, /GPU lista/);
  assert.equal(gateway.state.warmups, 3);

  gateway.state.gpu = "off";
  gateway.state.warmups = 0;
  gateway.state.warmupReadyAfter = 1_000;
  await writeFile(box.out, "{}");
  const timeout = await cli(["claude"], { ...box.env, CLABE402_GPU_WAIT_MS: "150" }).done;
  assert.equal(timeout.code, 3, timeout.out);
  assert.match(timeout.out, /no respondió/);
  assert.deepEqual(JSON.parse(await readFile(box.out, "utf8")), {}, "Claude Code did not start");

  // A model that runs on a managed service needs no GPU.
  gateway.state.warmups = 0;
  assert.equal((await cli(["grok", "--modelo", "modelo-b"], box.env).done).code, 0);
  assert.equal(gateway.state.warmups, 0);
});

test("without a terminal and without a session the CLI explains what to do instead of waiting", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  const run = await cli(["codex"], box.env).done;
  assert.equal(run.code, 2);
  assert.match(run.out, /No hay sesión/);
  await saveConfig(box.env, { url: gateway.url, api_key: "sk-refill-" + "x".repeat(43), credential_source: "device" });
  const revoked = await cli(["codex"], box.env).done;
  assert.equal(revoked.code, 2);
  assert.match(revoked.out, /ya no es válida/);
  const saved = JSON.parse(await readFile(join(box.env.CLABE402_CONFIG_DIR!, "config.json"), "utf8")) as Record<string, unknown>;
  assert.equal(saved.api_key, undefined, "an invalid key is forgotten");
  assert.equal(saved.url, gateway.url);
});

test("login: voucher and API key are read hidden from stdin, never from argv", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  const bad = await cli(["login", "--voucher"], box.env, "RFL-MALO-0000-0000\n").done;
  assert.equal(bad.code, 1);
  assert.match(bad.out, /Ese voucher no existe/);
  const good = await cli(["login", "--voucher"], box.env, "rfl-buen-ocod-igo1\n").done;
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /Voucher canjeado/);
  assert.ok(!good.out.includes("RFL-BUEN"), "the voucher is not echoed");
  const invalid = await cli(["login", "--llave"], box.env, "sk-refill-corta\n").done;
  assert.equal(invalid.code, 1);
  assert.match(invalid.out, /no parece una API key/);
  const wrong = await cli(["login", "--llave"], box.env, "sk-refill-" + "z".repeat(43) + "\n").done;
  assert.equal(wrong.code, 1);
  assert.match(wrong.out, /no es válida/);
  const ok = await cli(["login", "--llave"], box.env, KEY + "\n").done;
  assert.equal(ok.code, 0, ok.out);
  const saved = JSON.parse(await readFile(join(box.env.CLABE402_CONFIG_DIR!, "config.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual([saved.api_key, saved.credential_source], [KEY, "api_key"]);
});

test("login --vincular: device code, browser approval, terminal key; logout revokes only that key", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  const run = await cli(["login", "--vincular"], box.env).done;
  assert.equal(run.code, 0, run.out);
  assert.match(run.out, /Código de vinculación: BCDF-GHJK/);
  assert.match(run.out, new RegExp(`${gateway.url.replace(/[.]/g, "\\.")}/vincular`), "the page comes from the configured gateway");
  assert.ok(!run.out.includes("evil.example"), "a URL sent by the server is never opened or shown");
  assert.ok(!run.out.includes("d".repeat(43)), "the device secret is not printed");
  assert.match(run.out, /Cuenta vinculada/);
  const saved = JSON.parse(await readFile(join(box.env.CLABE402_CONFIG_DIR!, "config.json"), "utf8")) as Record<string, unknown>;
  assert.deepEqual([saved.api_key, saved.credential_source], [TERMINAL_KEY, "device"]);
  const out = await cli(["logout"], box.env).done;
  assert.equal(out.code, 0, out.out);
  assert.deepEqual(gateway.state.revoked, [TERMINAL_KEY]);
  assert.equal((JSON.parse(await readFile(join(box.env.CLABE402_CONFIG_DIR!, "config.json"), "utf8")) as Record<string, unknown>).api_key, undefined);

  // A key pasted by the user is the same one their browser uses: logout forgets it here but does not revoke it.
  await saveConfig(box.env, { url: gateway.url, api_key: KEY, credential_source: "api_key" });
  const local = await cli(["logout"], box.env).done;
  assert.match(local.out, /no la revoqué/);
  assert.deepEqual(gateway.state.revoked, [TERMINAL_KEY]);
  assert.ok(gateway.state.keys.has(KEY));
});

test("login --vincular: rejection and expiry stop without saving anything", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  gateway.state.device.deny = true;
  const denied = await cli(["login", "--vincular"], box.env).done;
  assert.equal(denied.code, 1);
  assert.match(denied.out, /Rechazaste la vinculación/);
  gateway.state.device = { ...gateway.state.device, deny: false, expire: true };
  const expired = await cli(["login", "--vincular"], box.env).done;
  assert.match(expired.out, /venció/);
  assert.equal(await exists(join(box.env.CLABE402_CONFIG_DIR!, "config.json")), false);
});

test("Ctrl+C while waiting for the browser cancels the request on the server", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  gateway.state.device.approveAfter = 1_000;
  const running = cli(["login", "--vincular"], box.env);
  for (let i = 0; i < 200 && !running.output().includes("Esperando autorización"); i++) await delay(25);
  running.child.kill("SIGINT");
  const result = await running.done;
  assert.equal(result.code, 130, result.out);
  assert.equal(gateway.state.device.status, "cancelled");
});

test("while the agent runs, Ctrl+C is the agent's; SIGTERM is forwarded and its code returned", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  const running = cli(["codex"], { ...box.env, FAKE_HOLD: "1500", FAKE_EXIT: "5" });
  for (let i = 0; i < 200 && !await exists(box.out + ".ready"); i++) await delay(25);
  running.child.kill("SIGINT");
  const first = await running.done;
  assert.equal(first.code, 5, "the CLI waited for the agent and kept its exit code");

  await rm(box.out + ".ready");
  await writeFile(box.out + ".signals", "");
  const again = cli(["codex"], { ...box.env, FAKE_HOLD: "5000" });
  for (let i = 0; i < 200 && !await exists(box.out + ".ready"); i++) await delay(25);
  again.child.kill("SIGTERM");
  const second = await again.done;
  assert.equal(second.code, 143);
  assert.match(await readFile(box.out + ".signals", "utf8"), /SIGTERM/);
});

test("doctor and modelos only read: no GPU start, no charge, no file", async (t) => {
  const { gateway, box } = await setup(["codex"]);
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY, credential_source: "device" });
  gateway.state.gpu = "off";
  const doctor = await cli(["doctor"], box.env).done;
  assert.equal(doctor.code, 0, doctor.out);
  assert.match(doctor.out, /Sesión de @ana \(vinculada desde el navegador\)/);
  assert.match(doctor.out, /GPU: off/);
  assert.match(doctor.out, /Codex 2\.5\.1/);
  assert.match(doctor.out, /Claude Code: no instalado/);
  assert.ok(!doctor.out.includes(KEY));
  const models = await cli(["modelos"], box.env).done;
  assert.match(models.out, /› modelo-a/);
  assert.match(models.out, /modelo-b/);
  assert.equal(gateway.state.warmups, 0);
  assert.ok(!gateway.state.requests.some((r) => r.method === "POST"), "read-only");
  assert.equal(await exists(join(box.env.CODEX_HOME!, "clabe402.config.toml")), false);
});

test("an unknown model is refused with the catalog's list", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });
  const run = await cli(["codex", "--modelo=no-existe"], box.env).done;
  assert.equal(run.code, 1);
  assert.match(run.out, /no está en el catálogo\. Disponibles: modelo-a, modelo-b/);
});

test("clabe402 login --correo requests a 6-digit code, retries invalid code, and saves email session", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  const run = cli(["login", "--correo", "juez@hackaton.mx"], box.env, "000000\n123456\n");
  const res = await run.done;
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /j\*\*\*@hackaton\.mx/);
  assert.match(res.out, /Cuenta creada: @juez/);
  const saved = JSON.parse(await readFile(join(box.env.CLABE402_CONFIG_DIR!, "config.json"), "utf8")) as {
    api_key?: string; credential_source?: string;
  };
  assert.equal(saved.credential_source, "email");
  assert.match(saved.api_key ?? "", /^sk-refill-e{43}$/);
});

test("clabe402 uso, /uso slash alias, and statusline work cleanly", async (t) => {
  const { gateway, box } = await setup();
  t.after(gateway.close);
  await saveConfig(box.env, { url: gateway.url, api_key: KEY });

  const uso = await cli(["/uso"], box.env).done;
  assert.equal(uso.code, 0, uso.out);
  assert.match(uso.out, /CLABE402 \| usuario=@ana \| saldo=20\.00 MXN \| gasto_hoy=0\.1250 MXN \| pedidos_hoy=3/);
  assert.match(uso.out, /modelo=gemma-4-26b \| pedidos=3/);

  const sl = await cli(["statusline"], { ...box.env, ANTHROPIC_MODEL: "gemma-4-26b" }).done;
  assert.equal(sl.code, 0, sl.out);
  assert.equal(sl.out.trim(), "Clabe402 · $20.00 MXN · gemma-4-26b");
});
