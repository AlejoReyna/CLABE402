import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { findAgent, agents } from "../src/agents/index.js";
import { modelTable, upsertModel } from "../src/agents/grok.js";
import { providerEntry, upsertProvider } from "../src/agents/opencode.js";
import { splitAgentArgs } from "../src/args.js";
import { ModelError, pickModel } from "../src/catalog.js";
import { updateFile } from "../src/fsutil.js";
import { which } from "../src/launch.js";
import { menuKey } from "../src/ui.js";
import { KEY, fakeGateway, main, sandbox, saveConfig } from "./helpers.js";

/** Like spawnSync, but keeps this process's event loop (and the fake gateway in it) running. */
function runAsync(cmd: string, args: string[], options: { env: NodeJS.ProcessEnv; cwd?: string }) {
  return new Promise<{ status: number | null; stdout: string }>((resolve) => {
    const child = spawn(cmd, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => stdout += chunk);
    child.stderr.on("data", (chunk) => stdout += chunk);
    child.on("exit", (status) => resolve({ status, stdout }));
  });
}

const model = { id: "m", label: "M", contextWindow: 8192, maxOutputTokens: 1024, tools: true, alwaysOn: false };

test("menu keys: arrows wrap, numbers jump, Enter picks, Ctrl+C and Esc cancel", () => {
  assert.equal(menuKey("\x1b[B", 0, 4), 1);
  assert.equal(menuKey("\x1b[A", 0, 4), 3);
  assert.equal(menuKey("\x1b[B", 3, 4), 0);
  assert.equal(menuKey("j", 1, 4), 2);
  assert.equal(menuKey("3", 0, 4), 2);
  assert.equal(menuKey("9", 0, 4), 0);
  assert.equal(menuKey("\r", 2, 4), "enter");
  assert.equal(menuKey("\x03", 2, 4), "cancel");
  assert.equal(menuKey("\x1b", 2, 4), "cancel");
});

test("agent names, aliases and arguments", () => {
  assert.deepEqual(agents.map((agent) => agent.id), ["codex", "claude", "opencode", "grok"]);
  assert.equal(findAgent("Claude-Code")?.id, "claude");
  assert.equal(findAgent("grok-build")?.id, "grok");
  assert.equal(findAgent("vim"), undefined);
  assert.deepEqual(splitAgentArgs(["--modelo", "x", "exec", "-m", "y", "--sin-esperar", "--", "--modelo", "z"]),
    { model: "x", noWait: true, passthrough: ["exec", "-m", "y", "--modelo", "z"] });
  assert.deepEqual(splitAgentArgs(["--model=q", "--help"]), { model: "q", noWait: false, passthrough: ["--help"] });
});

test("models come from the catalog: default, requested, interface and fallbacks", () => {
  const catalog = [
    { id: "chat-only", label: "Chat", interfaces: ["chat_completions"] },
    { id: "full", label: "Full", default: true, context_length: 65536, max_output_tokens: 8192 },
    { id: "bare", label: "" },
  ];
  assert.equal(pickModel(catalog, { fallbackContext: 16384 }).id, "full");
  assert.equal(pickModel(catalog, { fallbackContext: 16384 }).contextWindow, 65536);
  const bare = pickModel(catalog, { requested: "bare", fallbackContext: 16384 });
  assert.deepEqual([bare.label, bare.contextWindow, bare.maxOutputTokens], ["bare", 16384, 4096]);
  assert.throws(() => pickModel(catalog, { requested: "chat-only", fallbackContext: 1, interface: "responses" }), ModelError);
  assert.throws(() => pickModel(catalog, { requested: "nada", fallbackContext: 1 }), /Disponibles: chat-only, full, bare/);
  assert.throws(() => pickModel([], { fallbackContext: 1 }), /no tiene modelos/);
  assert.equal(pickModel([catalog[0]!], { fallbackContext: 1, interface: "chat_completions" }).id, "chat-only");
});

test("OpenCode: V1 and V2 entries, replace in place, broken files refused", () => {
  const v2 = providerEntry("https://g", model, false);
  const v1 = providerEntry("https://g", model, true);
  assert.equal(v2.key, "providers");
  assert.equal(v1.key, "provider");
  const text = upsertProvider(undefined, "p", v2);
  assert.ok(JSON.parse(text).providers.clabe402.settings.baseURL === "https://g/v1");
  assert.ok(!text.includes("sk-refill"));
  const replaced = upsertProvider(text, "p", providerEntry("https://otro", model, false));
  assert.match(replaced, /https:\/\/otro\/v1/);
  assert.doesNotMatch(replaced, /https:\/\/g\/v1/);
  assert.equal(upsertProvider(replaced, "p", providerEntry("https://otro", model, false)), replaced);
  assert.throws(() => upsertProvider("{ \"a\": ", "p", v2), /no es JSON\/JSONC válido/);
  assert.throws(() => upsertProvider("[]", "p", v2), /no contiene un objeto/);
  assert.throws(() => upsertProvider("{\"providers\": 3}", "p", v2), /no es un objeto/);
});

test("Grok: adds, replaces only its own table, keeps the rest, refuses broken TOML", () => {
  const table = modelTable("https://g", model);
  const original = "default_model = \"mio\"\n\n[model.mio]\nmodel = \"x\" # mío\n\n# siguiente\n[ui]\ntheme = \"dark\"\n";
  const added = upsertModel(original, "p", table);
  assert.ok(added.startsWith(original));
  const replaced = upsertModel(added.replace("https://g/v1", "https://viejo/v1"), "p", table);
  assert.equal(replaced, added);
  const middle = "[model.clabe402]\nmodel = \"viejo\"\n\n# siguiente\n[ui]\ntheme = \"dark\"\n";
  const updated = upsertModel(middle, "p", table);
  assert.match(updated, /# siguiente\n\[ui\]\ntheme = "dark"\n$/);
  assert.doesNotMatch(updated, /viejo/);
  assert.throws(() => upsertModel("[model\n", "p", table), /no es TOML válido/);
  assert.throws(() => upsertModel("model = 3\n", "p", table), /no es una tabla/);
});

test("file updates: backup, atomic write, mode kept, no-op when equal", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clabe402-fs-"));
  const path = join(dir, "a.toml");
  assert.deepEqual(await updateFile(path, "uno\n", undefined), { path, changed: true });
  await chmod(path, 0o600);
  const second = await updateFile(path, "dos\n", "uno\n");
  assert.equal(second.changed, true);
  assert.equal(await readFile(second.backup!, "utf8"), "uno\n");
  assert.equal((await import("node:fs")).statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(await updateFile(path, "dos\n", "dos\n"), { path, changed: false });
  assert.deepEqual((await readdir(dir)).filter((name) => name.includes(".tmp")), [], "no temp files left");
});

test("executable detection follows PATH and skips files that cannot run", async () => {
  const dir = await mkdtemp(join(tmpdir(), "clabe402-which-"));
  await writeFile(join(dir, "codex"), "#!/bin/sh\n");
  assert.equal(await which("codex", { PATH: dir }), undefined, "not executable");
  await chmod(join(dir, "codex"), 0o755);
  assert.equal(await which("codex", { PATH: `/nada:${dir}` }), join(dir, "codex"));
  assert.equal(await which("grok", { PATH: dir }), undefined);
});

test("settings saved by the previous CLI keep working", async () => {
  const gateway = await fakeGateway();
  const box = await sandbox(["codex"]);
  try {
    await saveConfig(box.env, { url: gateway.url + "/v1", api_key: KEY, phone: "5512341234", context_window: 8192 });
    const run = await runAsync(process.execPath, ["--import", "tsx", main, "saldo"], { env: box.env });
    assert.equal(run.status, 0, run.stdout);
    assert.match(run.stdout, /\$20\.00 MXN/);
  } finally {
    await gateway.close();
  }
});

const terminal = fileURLToPath(new URL("./fixtures/terminal.py", import.meta.url));
const hasPython = spawnSync("python3", ["-c", "import pty"]).status === 0;

test("interactive menu: header, arrow keys and Enter open the chosen app", { skip: !hasPython && "sin python3/pty" }, async () => {
  const gateway = await fakeGateway();
  const box = await sandbox();
  try {
    await saveConfig(box.env, { url: gateway.url, api_key: KEY });
    const spec = { argv: [process.execPath, "--import", "tsx", main], steps: [["AGENTES DE CÓDIGO", "\\x1b[B"], ["Claude Code", "\\r"]] };
    const run = await runAsync("python3", ["-I", terminal, JSON.stringify(spec)], {
      env: { ...box.env, NO_COLOR: "", COLORTERM: "truecolor" },
      cwd: join(fileURLToPath(new URL(".", import.meta.url)), ".."),
    });
    assert.match(run.stdout, /CLABE 402/);
    assert.match(run.stdout, /Inferencia IA en MXN para tus agentes de código/);
    assert.match(run.stdout, /\x1b\[38;2;232;236;242m/, "Truecolor silver token rendered");
    for (const label of ["Codex", "Claude Code", "OpenCode", "Grok Build", "Consultar saldo", "Recargar con CoDi", "Configuración"]) {
      assert.ok(run.stdout.includes(label), label);
    }
    assert.match(run.stdout, /Iniciando Claude Code/);
    assert.match(run.stdout, /__EXIT__=0/);
    assert.ok((JSON.parse(await readFile(box.out, "utf8")) as { argv: string[] }).argv.includes("--settings"));

    // NO_COLOR=1 in TTY keeps layout clean with zero color codes.
    const noColor = await runAsync("python3", ["-I", terminal, JSON.stringify({ ...spec, steps: [["AGENTES DE CÓDIGO", "\\x03"]] })], {
      env: { ...box.env, COLORTERM: "truecolor", NO_COLOR: "1" },
    });
    assert.match(noColor.stdout, /CLABE 402/);
    assert.ok(!/\x1b\[(?:38|48);/.test(noColor.stdout), "NO_COLOR=1 emits no fg/bg color codes");
    assert.match(noColor.stdout, /__EXIT__=130/);

    // No session yet: main menu shows explicit "Iniciar sesión", and running an agent goes straight to browser linking.
    await saveConfig(box.env, { url: gateway.url });
    const loggedOut = await runAsync("python3", ["-I", terminal, JSON.stringify({ argv: [process.execPath, "--import", "tsx", main], steps: [["Iniciar sesión", "\\x03"]] })], { env: box.env });
    assert.ok(loggedOut.stdout.includes("Iniciar sesión"), "explicit login item when logged out");
    assert.match(loggedOut.stdout, /__EXIT__=130/);

    const access = await runAsync("python3", ["-I", terminal, JSON.stringify({ argv: [process.execPath, "--import", "tsx", main, "codex"], steps: [["BCDF-GHJK", "\\x03"]] })], { env: box.env });
    assert.match(access.stdout, /Vincular dispositivo/);
    assert.match(access.stdout, /BCDF-GHJK/);
    assert.match(access.stdout, /__EXIT__=130/);
  } finally {
    await gateway.close();
  }
});

test("non-TTY (pipe) mode emits zero ANSI escape codes", async () => {
  const gateway = await fakeGateway();
  const box = await sandbox(["codex"]);
  try {
    await saveConfig(box.env, { url: gateway.url, api_key: KEY, credential_source: "device" });
    for (const args of [["doctor"], ["modelos"], ["saldo"]]) {
      const res = await runAsync(process.execPath, ["--import", "tsx", main, ...args], {
        env: { ...box.env, COLORTERM: "truecolor" },
      });
      assert.equal(res.status, 0, res.stdout);
      assert.ok(!/\x1b\[/.test(res.stdout), `pipe mode for ${args.join(" ")} must not emit ANSI`);
    }
  } finally {
    await gateway.close();
  }
});

test("hidden input: a voucher typed in a terminal is not echoed", { skip: !hasPython && "sin python3/pty" }, async () => {
  const gateway = await fakeGateway();
  const box = await sandbox();
  try {
    await mkdir(box.env.CLABE402_CONFIG_DIR!, { recursive: true });
    const spec = { argv: [process.execPath, "--import", "tsx", main, "login", "--voucher", "--url", gateway.url], steps: [["no se muestra", "RFL-BUEN-OCOD-IGO1\\r"]] };
    const run = await runAsync("python3", ["-I", terminal, JSON.stringify(spec)], { env: box.env });
    assert.match(run.stdout, /Voucher canjeado/);
    assert.ok(!run.stdout.includes("RFL-BUEN-OCOD-IGO1"), "the code never shows on screen");
    assert.match(run.stdout, /__EXIT__=0/);
  } finally {
    await gateway.close();
  }
});
