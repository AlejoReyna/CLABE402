#!/usr/bin/env node
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { ApiError, Gateway, type Account } from "./api.js";
import { chooseAccess, ensureSession, linkDevice, redeemVoucher, useApiKey } from "./auth.js";
import { agents, findAgent, type AgentAdapter } from "./agents/index.js";
import { ConfigFileError } from "./agents/config-error.js";
import { claude as claudeAdapter } from "./agents/claude.js";
import { ModelError, pickModel, type ModelInfo } from "./catalog.js";
import { PROFILE, fitsWindow, handoffPrompt, lastSession, writeProfile } from "./codex.js";
import { claudeFits, lastClaudeSession } from "./claude.js";
import { configPath, forgetCredentials, loadSettings, saveSettings, type Settings } from "./config.js";
import { explainError, topup, waitForGpu } from "./flows.js";
import { readIfExists } from "./fsutil.js";
import { run, which } from "./launch.js";
import {
  Exit, bold, confirm, dim, fail, gold, green, interactive, money, readSecret, red, say, select, warn,
} from "./ui.js";
import { VERSION } from "./version.js";
import { parseArgs, splitAgentArgs } from "./args.js";

type Flags = ReturnType<typeof parseArgs>["flags"];

const defaultPrompt = "Se acabó la cuota del modelo anterior y ya cambiaste a Clabe402. Sigue con la tarea donde te quedaste.";

function requireKey(settings: Settings) {
  if (!settings.api_key) fail("No hay sesión. Corre `clabe402 login` (o define CLABE402_API_KEY).");
  return settings.api_key!;
}

function flagString(flags: Flags, ...names: string[]) {
  for (const name of names) {
    const value = flags.get(name);
    if (typeof value === "string") return value;
  }
  return undefined;
}

/** `<bin> --version`, without a shell and with a short timeout. Only for display and schema choice. */
function agentVersion(bin: string) {
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin)) return Promise.resolve(undefined);
  return new Promise<string | undefined>((resolve) => {
    execFile(bin, ["--version"], { timeout: 5_000, windowsHide: true }, (error, stdout) => {
      resolve(error ? undefined : /\d+\.\d+(\.\d+)?/.exec(String(stdout))?.[0]);
    });
  });
}

async function locate(adapter: AgentAdapter) {
  return which(process.env[adapter.binEnv] ?? adapter.bin);
}

function installHelp(adapter: AgentAdapter) {
  const platform = process.platform;
  const os = platform === "darwin" ? "macOS" : platform === "win32" ? "Windows" : "Linux";
  say(red("✗ ") + `No encontré ${adapter.name} en esta computadora.`);
  say();
  say(`Para instalarlo en ${os} (instrucciones oficiales):`);
  for (const line of adapter.install(platform)) say("  " + gold(line));
  say(dim(`  Más información: ${adapter.docs}`));
  say();
  say(`Clabe402 no instala programas por ti. Cuando termines, vuelve a correr ${gold("clabe402 " + adapter.id)}.`);
}

async function catalogModel(settings: Settings, adapter: AgentAdapter | undefined, requested?: string): Promise<ModelInfo> {
  const list = await new Gateway(settings).models();
  try {
    return pickModel(list.data, {
      requested: requested ?? settings.model,
      fallbackContext: settings.context_window,
      ...(adapter ? { interface: adapter.interface } : {}),
    });
  } catch (error) {
    if (error instanceof ModelError) fail(error.message);
    throw error;
  }
}

/** Balance must cover at least the smallest answer before an agent starts. Recharging is always the user's choice. */
async function ensureBalance(gateway: Gateway, account: Account, settings: Settings): Promise<Account> {
  if (Number(account.balance_mxn) > 0) return account;
  say(gold("! ") + `Tu saldo es ${money(account.balance_mxn)} MXN.`);
  if (!interactive()) fail("Recarga con `clabe402 recargar` y vuelve a intentarlo.", 2);
  const choice = await select("¿Quieres recargar ahora con CoDi?", [
    { value: "20", label: "Recargar $20 MXN" },
    { value: "10", label: "Recargar $10 MXN" },
    { value: "50", label: "Recargar $50 MXN" },
    { value: "no", label: "Ahora no" },
  ] as const);
  if (choice === "no") throw new Exit("No se abrió la app. Recarga cuando quieras con `clabe402 recargar`.", 0);
  const paid = await topup(gateway, Number(choice), settings.phone, account);
  if (paid === null) throw new Exit("No se abrió la app porque el cobro venció.", 2);
  return gateway.balance();
}

/** Real GPU state before starting. Waking it is fine here: the user is about to use the model. */
async function ensureModelReady(gateway: Gateway, model: ModelInfo) {
  if (model.alwaysOn) return;
  const status = await gateway.gpuStatus().catch(() => undefined);
  if (status?.state === "ready") return;
  say(dim(`El modelo corre en una GPU dedicada${status ? ` (estado: ${status.state})` : ""}. La preparo antes de abrir la app.`));
  if (await waitForGpu(gateway)) return;
  if (!interactive() || !await confirm("¿Abrir la app de todos modos? Sus primeras respuestas pueden tardar o fallar.", false)) {
    throw new Exit("No se abrió la app. Prueba otra vez en unos minutos.", 3);
  }
}

async function runAgent(adapter: AgentAdapter, argv: string[]) {
  const { model: requested, noWait, passthrough } = splitAgentArgs(argv);
  const settings = await loadSettings();
  // 1. The app must be installed before anything is configured or any credential is asked for.
  const bin = await locate(adapter);
  if (!bin) {
    installHelp(adapter);
    return 4;
  }
  // 2. Session: saved key, or the access menu.
  const session = await ensureSession(settings, adapter.id);
  const gateway = new Gateway(settings);
  // 3. Model from the gateway's catalog.
  const model = await catalogModel(settings, adapter, requested);
  // 4. Balance and GPU.
  const account = await ensureBalance(gateway, session.account, settings);
  say(green("✓ ") + `Saldo disponible ${money(account.balance_mxn)} MXN`);
  if (!noWait) await ensureModelReady(gateway, model);
  // 5. Config for this app and launch.
  const version = await agentVersion(bin);
  let prepared;
  try {
    prepared = await adapter.prepare({
      gateway: settings.url, apiKey: session.apiKey, model, args: passthrough, env: process.env,
      ...(version ? { version } : {}),
    }, bin);
  } catch (error) {
    if (error instanceof ConfigFileError) fail(error.message);
    throw error;
  }
  for (const change of prepared.changes.filter((c) => c.changed)) {
    say(dim(`  Configuré ${change.path}${change.backup ? ` (tu versión anterior quedó en ${change.backup})` : ""}`));
  }
  say(gold("● ") + `Iniciando ${adapter.name}... ${dim(`(${model.id})`)}`);
  try {
    return await run(prepared.launch);
  } catch (error) {
    fail(`No se pudo iniciar ${adapter.name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await prepared.cleanup?.().catch(() => undefined);
  }
  return 1;
}

async function cmdLogin(flags: Flags) {
  const settings = await loadSettings();
  const url = flagString(flags, "url");
  if (url) settings.url = url.replace(/\/+$/, "").replace(/\/v1$/, "");
  if (url) await saveSettings({ url: settings.url });
  const phone = flagString(flags, "phone")?.replace(/\D/g, "").slice(-10);
  if (phone !== undefined && phone.length !== 10) fail("El teléfono debe tener 10 dígitos.");
  const window = flagString(flags, "ventana") !== undefined ? Number(flagString(flags, "ventana")) : undefined;
  if (window !== undefined && !(window >= 4096)) fail("La ventana debe ser un número de tokens, por ejemplo 32768.");
  settings.key_from_env = false;
  const voucher = flags.get("voucher");
  let session;
  if (typeof voucher === "string") {
    // Kept for older scripts; the hidden prompt (`--voucher` alone) keeps it out of the shell history.
    session = await redeemVoucher(settings, voucher);
  } else if (voucher === true) {
    session = await redeemVoucher(settings, await readSecret("Escribe tu voucher (no se muestra): "));
  } else if (flags.has("demo")) {
    const demo = await new Gateway({ url: settings.url }).demoSession();
    await saveSettings({ url: settings.url, api_key: demo.api_key, credential_source: "demo" });
    session = { apiKey: demo.api_key, account: await new Gateway({ url: settings.url, api_key: demo.api_key }).balance() };
  } else if (flags.has("vincular")) {
    session = await linkDevice(settings, "login");
  } else if (interactive() && !flags.has("llave")) {
    session = await chooseAccess(settings, "login");
  } else {
    session = await useApiKey(settings, await readSecret("Pega tu llave sk-refill-… (no se muestra): "));
  }
  if (phone || window) await saveSettings({ ...(phone ? { phone } : {}), ...(window ? { context_window: window } : {}) });
  say(green("✓ ") + `Sesión de @${session.account.handle} · saldo ${money(session.account.balance_mxn)}`);
  say(dim(`  Guardada en ${configPath()} (permisos 600).`));
  if (phone) say(dim(`  Push CoDi al …${phone.slice(-4)}.`));
}

async function cmdLogout() {
  const settings = await loadSettings();
  if (settings.key_from_env) {
    say("La llave viene de la variable CLABE402_API_KEY; quítala de tu entorno para cerrar la sesión.");
    return;
  }
  if (!settings.api_key) {
    say("No había una sesión guardada.");
    return;
  }
  if (settings.credential_source === "device") {
    try {
      await new Gateway(settings).revokeCurrentKey();
      say(green("✓ ") + "Revoqué la llave de esta terminal en el servidor.");
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) say(dim("La llave de esta terminal ya no era válida."));
      else {
        await forgetCredentials();
        fail("Borré la sesión de esta computadora, pero no pude revocar la llave en el servidor. Revisa tu conexión: "
          + (error instanceof Error ? error.message : String(error)));
      }
    }
  } else {
    say(dim("Esta llave no se creó para esta terminal (voucher, API key o CoDi), así que no la revoqué: sigue sirviendo donde la uses."));
  }
  await forgetCredentials();
  say(green("✓ ") + "Sesión cerrada en esta computadora.");
}

async function cmdBalance() {
  const settings = await loadSettings();
  requireKey(settings);
  const account = await new Gateway(settings).balance();
  say(`${bold(money(account.balance_mxn))} MXN · @${account.handle}`);
  const last = account.usage_stats?.last;
  if (last) say(dim(`Último pedido: ${last.model} · ${money(last.cost_mxn)}`));
  if (account.pending_charge) say(gold("Cobro pendiente: ") + money(account.pending_charge.amount_mxn));
}

async function cmdTopup(positional: string[], flags: Flags) {
  const settings = await loadSettings();
  requireKey(settings);
  const gateway = new Gateway(settings);
  const config = await gateway.publicConfig();
  let amount = Number(positional[0] ?? 20);
  if (flags.has("centavo")) {
    if (!config.allow_test_cent) fail("Este gateway no tiene activado el cobro de prueba de un centavo.");
    amount = 0.01;
  }
  if (![10, 20, 50, 0.01].includes(amount)) fail("El monto debe ser 10, 20 o 50 (o --centavo).");
  const pushFlag = flags.get("push");
  const phone = flags.has("qr") ? undefined
    : typeof pushFlag === "string" ? pushFlag.replace(/\D/g, "").slice(-10)
    : pushFlag === true || settings.phone ? settings.phone : undefined;
  if (pushFlag === true && !settings.phone) fail("Falta tu teléfono: `clabe402 login --phone 55XXXXXXXX` o `--push 55XXXXXXXX`.");
  if (phone !== undefined && phone.length !== 10) fail("El teléfono debe tener 10 dígitos.");
  const balance = await topup(gateway, amount, phone);
  if (balance === null) throw new Exit("", 2);
  say(dim("  La GPU ya se está prendiendo (la enciende el pago)."));
  if (flags.has("esperar-gpu") || flags.has("seguir")) {
    if (!await waitForGpu(gateway)) throw new Exit("", 3);
  }
  if (flags.has("seguir")) return cmdContinue(flags);
  say();
  say(bold("Siguiente: ") + `sal (Ctrl+C) y corre ${gold("clabe402 seguir")}` + dim(" (Codex)") + ` o ${gold("clabe402 seguir --claude")}` + dim(" (Claude Code) para retomar la tarea con Clabe402."));
  return 0;
}

async function cmdGpu() {
  const settings = await loadSettings();
  requireKey(settings);
  if (!await waitForGpu(new Gateway(settings))) throw new Exit("", 3);
}

async function cmdSetup(flags: Flags) {
  const settings = await loadSettings();
  const window = flagString(flags, "ventana") !== undefined ? Number(flagString(flags, "ventana")) : undefined;
  const model = await catalogModel(settings, agents[0], flagString(flags, "modelo", "model"));
  const profile = await writeProfile(settings.url, model.id, window ?? model.contextWindow);
  say(green("✓ ") + `Perfil de Codex ${profile.changed ? "escrito" : "al día"} en ${profile.path}`);
  if (profile.backup) say(dim(`  El anterior quedó en ${profile.backup}`));
  say(dim(`  Úsalo con: clabe402 codex   (o CLABE402_API_KEY=… codex --profile ${PROFILE})`));
}

async function cmdContinue(flags: Flags): Promise<number> {
  const settings = await loadSettings();
  const key = requireKey(settings);
  const gateway = new Gateway(settings);
  const adapter = flags.has("claude") ? claudeAdapter : agents[0]!;
  const bin = await locate(adapter);
  if (!bin) {
    installHelp(adapter);
    return 4;
  }
  const model = await catalogModel(settings, adapter, flagString(flags, "modelo", "model"));
  if (!flags.has("sin-esperar")) {
    if (!await waitForGpu(gateway)) return 3;
  }
  const prompt = flagString(flags, "mensaje") ?? defaultPrompt;
  if (adapter.id === "claude") return continueClaude(settings, key, model, bin, prompt, flags);
  await writeProfile(settings.url, model.id, model.contextWindow);
  const env = { ...process.env, CLABE402_API_KEY: key };
  const session = await lastSession();
  if (!session || flags.has("nuevo")) {
    say(gold("● ") + "Abriendo Codex con el perfil clabe402.");
    return run({ bin, args: ["--profile", PROFILE], env });
  }
  const { estimated, fits } = fitsWindow(session, model.contextWindow);
  if ((fits && !flags.has("resumen")) || flags.has("resume")) {
    // Codex refuses to resume a thread under another provider ("Cannot change this thread's model provider"),
    // so a ChatGPT session is forked: same history, new thread on clabe402.
    const sameProvider = !session.provider || session.provider === PROFILE;
    say(gold("● ") + `${sameProvider ? "Retomando" : "Continuando"} tu sesión de Codex ${dim(session.id.slice(0, 8))} con Clabe402 ${dim(`(~${estimated} tokens de historial)`)}`);
    if (!sameProvider) say(dim(`  Era de ${session.provider}; Codex no deja cambiarla de proveedor, así que la copio (codex fork) con todo su historial.`));
    return run({ bin, args: [sameProvider ? "resume" : "fork", session.id, "--profile", PROFILE, prompt], env });
  }
  say(gold("● ") + (flags.has("resumen") ? `Sesión ${dim(session.id.slice(0, 8))}: la paso como resumen, como pediste.`
    : `Tu sesión ${dim(session.id.slice(0, 8))} tiene ~${estimated} tokens y no cabe en la ventana del modelo.`));
  say(dim("  Abro una sesión nueva con un resumen de la tarea (pedidos, últimos pasos y tu último mensaje)."));
  return run({ bin, args: ["--profile", PROFILE, handoffPrompt(session)], env });
}

async function continueClaude(settings: Settings, key: string, model: ModelInfo, bin: string, prompt: string, flags: Flags) {
  const session = flags.has("nuevo") ? null : await lastClaudeSession();
  let args: string[] = [];
  if (session) {
    const { estimated, fits } = claudeFits(session, model.contextWindow);
    if ((fits && !flags.has("resumen")) || flags.has("resume")) {
      say(gold("● ") + `Retomando tu conversación de Claude Code ${dim(session.id.slice(0, 8))} con Clabe402 ${dim(`(~${estimated} tokens de historial)`)}`);
      args = ["--resume", session.id, prompt];
    } else {
      say(gold("● ") + (flags.has("resumen") ? `Conversación ${dim(session.id.slice(0, 8))}: la paso como resumen, como pediste.`
        : `Tu conversación ${dim(session.id.slice(0, 8))} tiene ~${estimated} tokens y no cabe en la ventana del modelo (${model.contextWindow}).`));
      say(dim("  Abro Claude Code nuevo con un resumen de la tarea (pedidos, últimos pasos y tu último mensaje)."));
      args = [handoffPrompt(session)];
    }
  } else {
    say(gold("● ") + "Abriendo Claude Code con Clabe402.");
  }
  const prepared = await claudeAdapter.prepare({ gateway: settings.url, apiKey: key, model, args, env: process.env }, bin);
  try {
    return await run(prepared.launch);
  } finally {
    await prepared.cleanup?.().catch(() => undefined);
  }
}

async function cmdModels(flags: Flags) {
  const settings = await loadSettings();
  const list = await new Gateway(settings).models();
  const chosen = flagString(flags, "usar");
  if (chosen) {
    if (!list.data.some((model) => model.id === chosen)) fail(`"${chosen}" no está en el catálogo.`);
    await saveSettings({ model: chosen });
    say(green("✓ ") + `Las apps abrirán con ${chosen}. Para volver al modelo del gateway: clabe402 modelos --usar-predeterminado`);
    return;
  }
  if (flags.has("usar-predeterminado")) {
    await saveSettings({}, ["model"]);
    say(green("✓ ") + "Las apps abrirán con el modelo predeterminado del gateway.");
    return;
  }
  const current = settings.model ?? (list.data.find((m) => m.default) ?? list.data[0])?.id;
  for (const model of list.data) {
    const extras = [model.context_length ? `${model.context_length} tokens` : "", model.always_on ? "siempre encendido" : ""]
      .filter(Boolean).join(" · ");
    say(`${model.id === current ? gold("› ") : "  "}${model.id}  ${dim(model.label + (extras ? " · " + extras : ""))}`);
  }
}

/** Read-only checks. It never starts the GPU, never charges and never changes a file. */
async function cmdDoctor() {
  const settings = await loadSettings();
  const ok = (text: string) => say(green("✓ ") + text);
  const bad = (text: string) => say(red("✗ ") + text);
  const note = (text: string) => say(gold("! ") + text);
  say(bold(`clabe402 ${VERSION}`) + dim(` · Node ${process.versions.node} · ${process.platform}`));
  say(dim(`Configuración: ${configPath()}`));
  const gateway = new Gateway(settings);
  try {
    await gateway.request("/health", { timeoutMs: 8_000 });
    ok(`Servidor ${settings.url}`);
  } catch (error) {
    bad(`Servidor ${settings.url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!settings.api_key) note("Sin sesión. Se pedirá al abrir una app (o corre `clabe402 login`).");
  else {
    try {
      const account = await gateway.balance();
      const how = settings.key_from_env ? "CLABE402_API_KEY" : { device: "vinculada desde el navegador", voucher: "voucher", api_key: "API key", codi: "CoDi", demo: "demo" }[settings.credential_source ?? "api_key"];
      ok(`Sesión de @${account.handle} (${how}) · saldo ${money(account.balance_mxn)} MXN`);
    } catch (error) {
      bad(error instanceof ApiError && error.status === 401 ? "La sesión guardada ya no es válida." : `No pude leer el saldo: ${error instanceof Error ? error.message : String(error)}`);
    }
    const gpu = await gateway.gpuStatus().catch(() => undefined);
    if (gpu) (gpu.state === "ready" ? ok : note)(`GPU: ${gpu.state}${gpu.state === "ready" ? "" : " (se prepara al abrir una app)"}`);
    const models = await gateway.models().catch(() => undefined);
    if (models) ok(`Modelos: ${models.data.map((m) => m.id).join(", ") || "ninguno"}`);
  }
  for (const adapter of agents) {
    const bin = await locate(adapter);
    if (!bin) {
      note(`${adapter.name}: no instalado (${adapter.install(process.platform)[0]})`);
      continue;
    }
    const version = await agentVersion(bin);
    const configured = [];
    for (const file of adapter.configFiles(process.env)) if (await readIfExists(file).catch(() => undefined) !== undefined) configured.push(file);
    ok(`${adapter.name} ${version ?? ""}`.trim() + dim(` · ${bin}${configured.length ? ` · config: ${configured.join(", ")}` : ""}`));
  }
  const claudeSettings = await readIfExists(join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json")).catch(() => undefined);
  if (claudeSettings && /"(apiKeyHelper|ANTHROPIC_AUTH_TOKEN)"/.test(claudeSettings)) {
    note("Tu ~/.claude/settings.json define apiKeyHelper o ANTHROPIC_AUTH_TOKEN; podría ganarle a Clabe402 en Claude Code.");
  }
}

async function interactiveMenu(): Promise<number> {
  say(bold("Clabe402"));
  say(dim("Inteligencia artificial en pesos mexicanos."));
  say();
  const choice = await select("¿Qué quieres abrir?", [
    ...agents.map((agent) => ({ value: agent.id as string, label: agent.name })),
    { value: "saldo", label: "Consultar saldo", gapBefore: true },
    { value: "recargar", label: "Recargar saldo" },
    { value: "config", label: "Configuración" },
  ]);
  say();
  const agent = findAgent(choice);
  if (agent) return runAgent(agent, []);
  if (choice === "saldo") {
    const settings = await loadSettings();
    if (!settings.api_key) await ensureSession(settings, "menu");
    await cmdBalance();
    return 0;
  }
  if (choice === "recargar") {
    const settings = await loadSettings();
    const session = await ensureSession(settings, "menu");
    const amount = await select("¿Cuánto quieres recargar?", [
      { value: "20", label: "$20 MXN" }, { value: "10", label: "$10 MXN" }, { value: "50", label: "$50 MXN" },
    ] as const);
    const paid = await topup(new Gateway(settings), Number(amount), settings.phone, session.account);
    return paid === null ? 2 : 0;
  }
  const action = await select("Configuración", [
    { value: "doctor", label: "Revisar mi instalación" },
    { value: "modelos", label: "Ver modelos" },
    { value: "login", label: "Entrar con otra cuenta" },
    { value: "logout", label: "Cerrar sesión" },
  ] as const);
  say();
  if (action === "doctor") await cmdDoctor();
  else if (action === "modelos") await cmdModels(new Map());
  else if (action === "login") await cmdLogin(new Map([["vincular", true]]));
  else await cmdLogout();
  return 0;
}

const help = `${bold("clabe402")} · tus apps de programación con saldo en pesos (CoDi)

  clabe402                        menú: Codex, Claude Code, OpenCode, Grok Build, saldo y recargas
  clabe402 codex|claude|opencode|grok [--modelo ID] [--sin-esperar] [-- ARGS DE LA APP]
  clabe402 login [--vincular | --voucher | --llave | --demo] [--phone 55XXXXXXXX] [--url URL]
  clabe402 logout                 cierra la sesión (y revoca la llave si se vinculó desde el navegador)
  clabe402 saldo
  clabe402 recargar [10|20|50] [--push [TEL] | --qr] [--centavo] [--esperar-gpu] [--seguir]
  clabe402 gpu                    espera a que la GPU esté lista
  clabe402 seguir [--claude] [--resumen | --resume | --nuevo] [--mensaje TEXTO] [--sin-esperar]
  clabe402 modelos [--usar ID | --usar-predeterminado]
  clabe402 codex-setup [--modelo ID] [--ventana TOKENS]
  clabe402 doctor                 revisa servidor, sesión y apps (no prende la GPU ni cobra)
  clabe402 --version | --help

Dentro de Codex o Claude Code, cuando se te acabe el uso:  ${gold("!clabe402 recargar")}
Config: ${configPath()}`;

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined) {
    if (interactive()) return interactiveMenu();
    say(help);
    return 0;
  }
  const agent = findAgent(command);
  if (agent) return runAgent(agent, rest);
  const { flags, positional } = parseArgs(rest);
  switch (command) {
    case "login": await cmdLogin(flags); return 0;
    case "logout": await cmdLogout(); return 0;
    case "saldo": case "balance": await cmdBalance(); return 0;
    case "recargar": case "topup": return await cmdTopup(positional, flags) ?? 0;
    case "gpu": await cmdGpu(); return 0;
    case "seguir": case "continue": return cmdContinue(flags);
    case "codex-setup": case "setup": await cmdSetup(flags); return 0;
    case "modelos": case "models": await cmdModels(flags); return 0;
    case "doctor": await cmdDoctor(); return 0;
    case "help": case "--help": case "-h": say(help); return 0;
    case "version": case "--version": case "-v": say(VERSION); return 0;
    default: fail(`No conozco el comando "${command}".\n\n` + help);
  }
  return 1;
}

main(process.argv.slice(2)).then((code) => process.exit(code), (error: unknown) => {
  if (error instanceof Exit) {
    if (error.message) warn((error.code === 0 ? "" : red("✗ ")) + error.message);
    process.exit(error.code);
  }
  try {
    explainError(error);
  } catch (explained) {
    warn(red("✗ ") + (explained instanceof Error ? explained.message : String(explained)));
    process.exit(explained instanceof Exit ? explained.code : 1);
  }
});
