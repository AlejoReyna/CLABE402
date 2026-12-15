#!/usr/bin/env node
import { execFile } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { ApiError, Gateway, type Account, type CatalogModel } from "./api.js";
import { chooseAccess, emailLogin, ensureSession, linkDevice, redeemVoucher, useApiKey } from "./auth.js";
import { agents, findAgent, type AgentAdapter } from "./agents/index.js";
import { ConfigFileError } from "./agents/config-error.js";
import { claude as claudeAdapter } from "./agents/claude.js";
import { withCodexYolo } from "./agents/codex.js";
import { ModelError, pickModel, type ModelInfo } from "./catalog.js";
import { PROFILE, fitsWindow, handoffPrompt, lastSession, writeProfile } from "./codex.js";
import { claudeFits, lastClaudeSession } from "./claude.js";
import { configPath, forgetCredentials, loadSettings, saveSettings, type Settings } from "./config.js";
import { explainError, topup, waitForGpu } from "./flows.js";
import { readIfExists } from "./fsutil.js";
import { run, which } from "./launch.js";
import {
  Exit, amber, ask, bold, breadcrumb, confirm, dim, emerald, fail, gold, green, interactive, mist, money,
  padVis, readSecret, red, renderHeaderMinimal, rule, say, select, selectCodiCharge, setTerminalTitle,
  showScreen, silver, slate, surfaceRow, termCols, truncVis, tty, warn,
} from "./ui.js";
import { VERSION } from "./version.js";
import { parseArgs, splitAgentArgs } from "./args.js";
import { COMMANDS, commandFor } from "./commands.js";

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

/** An app the gateway cannot serve yet: say why and change nothing. */
function unsupportedHelp(adapter: AgentAdapter, installed: boolean) {
  const lines = adapter.unsupported ?? [];
  say(gold("! ") + (lines[0] ?? `${adapter.name} todavía no se puede conectar a Clabe402.`));
  for (const line of lines.slice(1)) say(line ? "  " + line : "");
  if (!installed) {
    say();
    say(dim(`  No lo encontré instalado. Instrucciones oficiales: ${adapter.install(process.platform)[0] ?? adapter.docs}`));
  }
  say(dim(`  Más información: ${adapter.docs}`));
}

async function catalogModel(settings: Settings, adapter: AgentAdapter | undefined, requested?: string): Promise<ModelInfo> {
  const gateway = new Gateway(settings);
  const [list, chat] = await Promise.all([
    gateway.models(),
    !requested && !settings.model ? gateway.chatModels() : Promise.resolve(undefined),
  ]);
  const preferred = requested ?? settings.model ?? (chat?.default && list.data.some((m) => m.id === chat.default) ? chat.default : undefined);
  try {
    return pickModel(list.data, {
      requested: preferred,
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

/** Real GPU state before starting. Only probes/wakes the primary EC2 GPU; Cloud Run / managed models run on demand. */
async function ensureModelReady(gateway: Gateway, model: ModelInfo, agentName?: string, balanceMxn?: string) {
  if (model.alwaysOn || model.servedOn) return;
  const status = await gateway.gpuStatus().catch(() => undefined);
  if (status?.state === "ready") return;
  if (tty && agentName) {
    say(breadcrumb(`Preparando entorno para ${agentName}`));
    say();
  } else {
    say(dim(`El modelo corre en una GPU dedicada${status ? ` (estado: ${status.state})` : ""}. La preparo antes de abrir la app.`));
  }
  if (await waitForGpu(gateway, { modelLabel: model.label || model.id, ...(agentName ? { agentName } : {}), ...(balanceMxn ? { balanceMxn } : {}) })) return;
  if (!interactive() || !await confirm("¿Abrir la app de todos modos? Sus primeras respuestas pueden tardar o fallar.", false)) {
    throw new Exit("No se abrió la app. Prueba otra vez en unos minutos.", 3);
  }
}

async function runAgent(adapter: AgentAdapter, argv: string[]) {
  const { model: requested, noWait, passthrough: rawPassthrough } = splitAgentArgs(argv);
  const passthrough = adapter.id === "codex" ? withCodexYolo(rawPassthrough) : rawPassthrough;
  const settings = await loadSettings();
  // 1. The app must be installed before anything is configured or any credential is asked for.
  const bin = await locate(adapter);
  if (adapter.unsupported) {
    unsupportedHelp(adapter, Boolean(bin));
    return 1;
  }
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
  if (!noWait) await ensureModelReady(gateway, model, adapter.name, account.balance_mxn);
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
  const startBalance = Number(account.balance_mxn);
  const watchCtrl = new AbortController();
  if (tty) {
    setTerminalTitle(`Clabe402 · ${money(account.balance_mxn)} MXN · ${adapter.name}`);
    void gateway.watchBalance(account.event_cursor, (bal) => {
      setTerminalTitle(`Clabe402 · ${money(bal)} MXN · ${adapter.name}`);
    }, watchCtrl.signal);
  }
  try {
    return await run(prepared.launch);
  } catch (error) {
    fail(`No se pudo iniciar ${adapter.name}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    watchCtrl.abort();
    if (tty) setTerminalTitle("");
    await prepared.cleanup?.().catch(() => undefined);
    if (tty) {
      const after = await gateway.balance().catch(() => undefined);
      if (after) {
        const spent = startBalance - Number(after.balance_mxn);
        if (spent > 0.000001) {
          say(`  ${emerald("✓")} ${mist(`Sesión de ${adapter.name} terminada`)}  ${slate("·")}  ${amber("-" + money(spent) + " MXN")}  ${slate("·")}  ${mist("Saldo restante")} ${bold(emerald(money(after.balance_mxn) + " MXN"))}`);
        }
      }
    }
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
  const correo = flags.get("correo") ?? flags.get("email");
  let session;
  if (typeof voucher === "string") {
    // Kept for older scripts; the hidden prompt (`--voucher` alone) keeps it out of the shell history.
    session = await redeemVoucher(settings, voucher);
  } else if (voucher === true) {
    session = await redeemVoucher(settings, await readSecret("Escribe tu voucher (no se muestra): "));
  } else if (correo !== undefined) {
    session = await emailLogin(settings, typeof correo === "string" ? correo : undefined);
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
    say(dim("Esta llave no se creó para esta terminal (correo, voucher, API key o CoDi), así que no la revoqué: sigue sirviendo donde la uses."));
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

function fmtTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

async function cmdUsage() {
  const settings = await loadSettings();
  requireKey(settings);
  const gateway = new Gateway(settings);
  const [account, today] = await Promise.all([
    gateway.balance(),
    gateway.usageToday().catch(() => ({ total_mxn: "0.000000", models: [] })),
  ]);
  const totalReqs = today.models.reduce((acc, m) => acc + m.requests, 0);
  const totalIn = today.models.reduce((acc, m) => acc + m.prompt_tokens, 0);
  const totalOut = today.models.reduce((acc, m) => acc + m.completion_tokens, 0);

  if (!tty) {
    say(`CLABE402 | usuario=@${account.handle} | saldo=${Number(account.balance_mxn).toFixed(2)} MXN | gasto_hoy=${Number(today.total_mxn).toFixed(4)} MXN | pedidos_hoy=${totalReqs} | tokens_in=${totalIn} | tokens_out=${totalOut}`);
    for (const m of today.models) {
      say(`CLABE402 | modelo=${m.model} | pedidos=${m.requests} | in=${m.prompt_tokens} | out=${m.completion_tokens} | costo=${Number(m.cost_mxn).toFixed(4)} MXN`);
    }
    return;
  }

  say(breadcrumb("Uso y consumo de hoy"));
  say();
  say(`  ${bold(slate("RESUMEN"))}`);
  say(`    ${emerald("●")} ${padVis(silver("Saldo disponible"), 20)}${bold(emerald(`${money(account.balance_mxn)} MXN`))}  ${slate(`(@${account.handle})`)}`);
  say(`    ${amber("◈")} ${padVis(silver("Gasto hoy"), 20)}${bold(silver(`${money(today.total_mxn)} MXN`))}  ${slate(`(${totalReqs} pedidos · ${fmtTokens(totalIn)} in / ${fmtTokens(totalOut)} out)`)}`);
  if (account.usage_stats?.avg_cost_mxn && account.usage_stats.samples > 0) {
    say(`    ${slate("○")} ${padVis(silver("Promedio / pedido"), 20)}${mist(`${money(account.usage_stats.avg_cost_mxn)} MXN`)}  ${slate(`(${account.usage_stats.samples} muestras)`)}`);
  }
  if (account.usage_stats?.last) {
    say(`    ${slate("○")} ${padVis(silver("Último pedido"), 20)}${mist(`${account.usage_stats.last.model} · ${money(account.usage_stats.last.cost_mxn)} MXN`)}`);
  }
  say();
  if (today.models.length) {
    say(`  ${bold(slate(padVis("MODELO", 26) + padVis("PEDIDOS", 10) + padVis("ENTRADA", 11) + padVis("SALIDA", 11) + "COSTO MXN"))}`);
    say(rule());
    for (const m of today.models) {
      say(`  ${padVis(silver(truncVis(m.model, 24)), 26)}${padVis(mist(String(m.requests)), 10)}${padVis(mist(fmtTokens(m.prompt_tokens)), 11)}${padVis(mist(fmtTokens(m.completion_tokens)), 11)}${emerald(`${money(m.cost_mxn)} MXN`)}`);
    }
  } else {
    say(`  ${slate("Todavía no hay consumo registrado hoy.")}`);
  }
  say();
  say(`  ${slate("Dentro de Codex o Claude Code usa")} ${silver("!clabe402 uso")} ${slate("o")} ${silver("!clabe402 recargar")}`);
}

/** Fast 1-line output for Claude Code's native `statusLine` bar. Never fails noisily. */
async function cmdStatusline() {
  try {
    const settings = await loadSettings();
    const apiKey = process.env.ANTHROPIC_AUTH_TOKEN || settings.api_key;
    const url = (process.env.ANTHROPIC_BASE_URL || settings.url).replace(/\/+$/, "").replace(/\/v1$/, "");
    if (!apiKey) return;
    const gateway = new Gateway({ url, api_key: apiKey });
    const account = await gateway.request<Account>("/v1/account/balance", { timeoutMs: 3_000 });
    const model = process.env.ANTHROPIC_MODEL || settings.model || "gemma-4-26b";
    say(`Clabe402 · ${money(account.balance_mxn)} MXN · ${model}`);
  } catch {
    // Keep Claude Code's status bar quiet if offline.
  }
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
  // Models that run elsewhere (always on, Cloud Run) need no GPU: waiting would wake the EC2 GPU for nothing.
  if (!flags.has("sin-esperar") && !model.alwaysOn && !model.servedOn) {
    if (!await waitForGpu(gateway)) return 3;
  }
  const prompt = flagString(flags, "mensaje") ?? defaultPrompt;
  if (adapter.id === "claude") return continueClaude(settings, key, model, bin, prompt, flags);
  await writeProfile(settings.url, model.id, model.contextWindow);
  const env = { ...process.env, CLABE402_API_KEY: key };
  const session = await lastSession();
  if (!session || flags.has("nuevo")) {
    say(gold("● ") + "Abriendo Codex con el perfil clabe402.");
    return run({ bin, args: withCodexYolo(["--profile", PROFILE]), env });
  }
  const { estimated, fits } = fitsWindow(session, model.contextWindow);
  if ((fits && !flags.has("resumen")) || flags.has("resume")) {
    // Codex refuses to resume a thread under another provider ("Cannot change this thread's model provider"),
    // so a ChatGPT session is forked: same history, new thread on clabe402.
    const sameProvider = !session.provider || session.provider === PROFILE;
    say(gold("● ") + `${sameProvider ? "Retomando" : "Continuando"} tu sesión de Codex ${dim(session.id.slice(0, 8))} con Clabe402 ${dim(`(~${estimated} tokens de historial)`)}`);
    if (!sameProvider) say(dim(`  Era de ${session.provider}; Codex no deja cambiarla de proveedor, así que la copio (codex fork) con todo su historial.`));
    return run({ bin, args: withCodexYolo([sameProvider ? "resume" : "fork", session.id, "--profile", PROFILE, prompt]), env });
  }
  say(gold("● ") + (flags.has("resumen") ? `Sesión ${dim(session.id.slice(0, 8))}: la paso como resumen, como pediste.`
    : `Tu sesión ${dim(session.id.slice(0, 8))} tiene ~${estimated} tokens y no cabe en la ventana del modelo.`));
  say(dim("  Abro una sesión nueva con un resumen de la tarea (pedidos, últimos pasos y tu último mensaje)."));
  return run({ bin, args: withCodexYolo(["--profile", PROFILE, handoffPrompt(session)]), env });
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
  const gateway = new Gateway(settings);
  const [list, gpu] = await Promise.all([
    gateway.models(),
    tty ? gateway.gpuStatus().catch(() => undefined) : Promise.resolve(undefined),
  ]);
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
  if (!tty) {
    for (const model of list.data) {
      const extras = [model.context_length ? `${model.context_length} tokens` : "", model.always_on ? "siempre encendido" : ""]
        .filter(Boolean).join(" · ");
      say(`${model.id === current ? "› " : "  "}${model.id}  ${model.label}${extras ? " · " + extras : ""}`);
    }
    return;
  }
  say(breadcrumb("Catálogo de modelos en MXN"));
  say();
  say(`  ${bold(slate(padVis("MODELO", 22) + padVis("ESTADO", 13) + padVis("ENTRADA / 1M", 16) + padVis("SALIDA / 1M", 14) + "PERFIL"))}`);
  say(rule());
  for (const model of list.data) {
    const active = model.id === current;
    const isReady = model.always_on || gpu?.state === "ready";
    const status = isReady ? emerald("● activo") : slate("○ reposo");
    const inp = model.pricing_mxn_per_million?.input ? `${money(model.pricing_mxn_per_million.input)} MXN` : "—";
    const out = model.pricing_mxn_per_million?.output ? `${money(model.pricing_mxn_per_million.output)} MXN` : "—";
    const profile = model.id.includes("1.7b") || model.label.toLowerCase().includes("nano") ? "Rápido" : "Código";
    const row = `  ${active ? bold(amber("›")) : " "} ${padVis(active ? bold(silver(truncVis(model.id, 19))) : mist(truncVis(model.id, 19)), 20)}${padVis(status, 13)}${padVis(active ? silver(inp) : mist(inp), 16)}${padVis(active ? silver(out) : mist(out), 14)}${mist(profile)}`;
    say(active ? surfaceRow(row, termCols() + 2) : row);
  }
  say();
  say(`  ${slate("Usa")} ${silver("clabe402 modelos --usar <id>")} ${slate("para cambiar el modelo por defecto, o la tecla")} ${silver("m")} ${slate("en el menú de")} ${silver("clabe402")}${slate(".")}`);
}

/** Read-only checks. It never starts the GPU, never charges and never changes a file. */
async function cmdDoctor() {
  const settings = await loadSettings();
  const gateway = new Gateway(settings);
  const t0 = Date.now();
  let apiOk = false;
  let apiErr = "";
  let apiMs = 0;
  try {
    await gateway.request("/health", { timeoutMs: 8_000 });
    apiOk = true;
    apiMs = Date.now() - t0;
  } catch (error) {
    apiErr = error instanceof Error ? error.message : String(error);
  }

  let account: Account | undefined;
  let balanceErr = "";
  let gpu: Awaited<ReturnType<Gateway["gpuStatus"]>> | undefined;
  let models: Awaited<ReturnType<Gateway["models"]>> | undefined;
  if (settings.api_key) {
    try {
      account = await gateway.balance();
    } catch (error) {
      balanceErr = error instanceof ApiError && error.status === 401
        ? "La sesión guardada ya no es válida."
        : `No pude leer el saldo: ${error instanceof Error ? error.message : String(error)}`;
    }
    [gpu, models] = await Promise.all([
      gateway.gpuStatus().catch(() => undefined),
      gateway.models().catch(() => undefined),
    ]);
  }

  const detected = await Promise.all(agents.map(async (adapter) => {
    const bin = await locate(adapter);
    if (!bin) return { adapter, bin: undefined, version: undefined, configured: [] as string[] };
    const version = await agentVersion(bin);
    const configured: string[] = [];
    for (const file of adapter.configFiles(process.env)) {
      if (await readIfExists(file).catch(() => undefined) !== undefined) configured.push(file);
    }
    return { adapter, bin, version, configured };
  }));

  const how = settings.key_from_env ? "CLABE402_API_KEY"
    : { device: "vinculada desde el navegador", email: "correo", voucher: "voucher", api_key: "API key", codi: "CoDi", demo: "demo" }[settings.credential_source ?? "api_key"];

  if (!tty) {
    say(`clabe402 ${VERSION} · Node ${process.versions.node} · ${process.platform}`);
    say(`Configuración: ${configPath()}`);
    say(apiOk ? `✓ Servidor ${settings.url} (${apiMs} ms)` : `✗ Servidor ${settings.url}: ${apiErr}`);
    if (!settings.api_key) say("! Sin sesión. Se pedirá al abrir una app (o corre `clabe402 login`).");
    else if (account) say(`✓ Sesión de @${account.handle} (${how}) · saldo ${money(account.balance_mxn)} MXN`);
    else say(`✗ ${balanceErr}`);
    if (gpu) say(`${gpu.state === "ready" ? "✓" : "!"} GPU: ${gpu.state}${gpu.state === "ready" ? "" : " (se prepara al abrir una app)"}`);
    if (models) say(`✓ Modelos: ${models.data.map((m) => m.id).join(", ") || "ninguno"}`);
    for (const d of detected) {
      if (!d.bin) say(`! ${d.adapter.name}: no instalado (${d.adapter.install(process.platform)[0]})`);
      else if (d.adapter.unsupported) say(`! ${d.adapter.name} ${d.version ?? ""}`.trim() + ` · ${d.bin} · todavía no se conecta a Clabe402`);
      else say(`✓ ${d.adapter.name} ${d.version ?? ""}`.trim() + ` · ${d.bin}${d.configured.length ? ` · config: ${d.configured.join(", ")}` : ""}`);
    }
  } else {
    say(breadcrumb("Diagnóstico del entorno"));
    say();
    say(`  ${bold(slate("INFRAESTRUCTURA"))}`);
    say(`    ${apiOk ? emerald("✓") : red("✗")} ${padVis(silver("Servidor API"), 20)}${padVis(apiOk ? mist(truncVis(settings.url, 32)) : red(truncVis(apiErr, 32)), 34)}${apiOk ? emerald(`${apiMs} ms`) : ""}`);
    if (!settings.api_key) {
      say(`    ${slate("○")} ${padVis(silver("Sesión"), 20)}${amber("Sin sesión activa")} ${slate("(clabe402 login)")}`);
    } else if (account) {
      say(`    ${emerald("✓")} ${padVis(silver("Sesión"), 20)}${padVis(mist(`@${account.handle} (${how})`), 34)}${slate("token válido")}`);
      say(`    ${emerald("✓")} ${padVis(silver("Saldo disponible"), 20)}${padVis(bold(emerald(`${money(account.balance_mxn)} MXN`)), 34)}${mist("CoDi activo")}`);
    } else {
      say(`    ${red("✗")} ${padVis(silver("Sesión"), 20)}${red(balanceErr)}`);
    }
    if (gpu) {
      const ready = gpu.state === "ready";
      say(`    ${ready ? emerald("●") : slate("○")} ${padVis(silver("GPU dedicada"), 20)}${padVis(mist(ready ? "Activa y lista" : `En reposo (${gpu.state})`), 34)}${slate("Cloud Run")}`);
    }
    if (models) {
      say(`    ${emerald("✓")} ${padVis(silver("Modelos"), 20)}${mist(models.data.map((m) => m.id).join(", ") || "ninguno")}`);
    }
    say();
    say(`  ${bold(slate("AGENTES DETECTADOS"))}`);
    for (const d of detected) {
      if (!d.bin) {
        say(`    ${slate("○")} ${padVis(mist(d.adapter.name), 20)}${slate(d.adapter.unsupported ? "no instalado · todavía no se conecta a Clabe402" : "no instalado")}`);
      } else if (d.adapter.unsupported) {
        say(`    ${amber("!")} ${padVis(silver(d.adapter.name), 20)}${padVis(mist(d.version ? `v${d.version}` : "instalado"), 12)}${slate("todavía no se conecta a Clabe402")}`);
      } else {
        say(`    ${emerald("✓")} ${padVis(silver(d.adapter.name), 20)}${padVis(mist(d.version ? `v${d.version}` : "instalado"), 12)}${slate(truncVis(d.bin, 32))}`);
      }
    }
    say();
    say(`  ${emerald("Todo listo para trabajar.")} ${mist("Ejecuta")} ${silver("npx clabe402")} ${mist("para abrir un agente.")}`);
  }

  const claudeSettings = await readIfExists(join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "settings.json")).catch(() => undefined);
  if (claudeSettings && /"(apiKeyHelper|ANTHROPIC_AUTH_TOKEN)"/.test(claudeSettings)) {
    say(`  ${amber("!")} ${mist("Tu ~/.claude/settings.json define apiKeyHelper o ANTHROPIC_AUTH_TOKEN; podría ganarle a Clabe402 en Claude Code.")}`);
  }
}

/** The model the apps open with when no --modelo is given: the saved choice, else the server's default. */
function activeModelId(settings: Settings, list: CatalogModel[] | undefined, chatDefault?: string) {
  if (settings.model) return settings.model;
  if (!list?.length) return undefined;
  if (chatDefault && list.some((m) => m.id === chatDefault)) return chatDefault;
  return (list.find((m) => m.default) ?? list[0])!.id;
}

const BACK = "__volver__";
const SERVER_DEFAULT = "predeterminado";

/**
 * Arrow-key model picker. "guardar" saves the choice for every app (like `modelos --usar`) and offers the
 * server's default; "retomar" only returns the id for this one task. Esc goes back (undefined).
 */
async function chooseModel(settings: Settings, mode: "guardar" | "retomar"): Promise<string | undefined> {
  const gateway = new Gateway(settings);
  const [list, chat] = await Promise.all([gateway.models(), gateway.chatModels()]);
  if (!list.data.length) fail("El gateway no tiene modelos disponibles ahora mismo.");
  const active = activeModelId(settings, list.data, chat?.default);
  const serverDefault = activeModelId({ ...settings, model: undefined } as Settings, list.data, chat?.default);
  const price = (m: CatalogModel) => m.pricing_mxn_per_million?.input
    ? `${money(m.pricing_mxn_per_million.input)} / ${money(m.pricing_mxn_per_million.output)} MXN por 1M`
    : m.always_on ? "siempre encendido" : "";
  const rows = [
    ...(mode === "guardar" && settings.model ? [{
      value: SERVER_DEFAULT,
      label: "Predeterminado del servidor",
      right: slate(serverDefault ?? ""),
    }] : []),
    ...list.data.map((m, i) => ({
      value: m.id,
      label: truncVis(m.label || m.id, 28),
      ...(i === 0 && mode === "guardar" && settings.model ? { gapBefore: true } : {}),
      right: `${padVis(m.id === active ? emerald("● actual") : "", 12)}${padVis(mist(truncVis(m.id, 24)), 26)}${slate(price(m))}`,
    })),
  ];
  const title = mode === "guardar" ? "Elige el modelo para tus apps" : "¿Con qué modelo retomas la tarea?";
  const picked = await select(title, rows, {
    initial: Math.max(0, rows.findIndex((row) => row.value === active)),
    keys: { "\x1b": BACK },
    command: (value) => mode === "guardar"
      ? value === SERVER_DEFAULT ? "clabe402 modelos --usar-predeterminado" : `clabe402 modelos --usar ${value}`
      : commandFor("seguir", value),
    headerLines: (w) => [breadcrumb(mode === "guardar" ? "Modelo" : "Retomar tarea", undefined, w), ""],
    labelWidth: 30,
    footer: "↑/↓ mover  ·  Enter elegir  ·  Esc volver",
    footerRight: "clabe402.xyz",
    fullScreen: true,
  });
  if (picked === BACK) return undefined;
  if (mode === "retomar") return picked;
  if (picked === SERVER_DEFAULT) {
    await saveSettings({}, ["model"]);
    return serverDefault ?? SERVER_DEFAULT;
  }
  await saveSettings({ model: picked });
  return picked;
}

/** Every command, for the `?` screen. */
function commandScreen() {
  const width = Math.max(...COMMANDS.flatMap((s) => s.rows.map(([cmd]) => cmd.length))) + 3;
  const wide = Math.max(...COMMANDS.flatMap((s) => s.rows.map(([, what]) => what.length))) + width + 4 <= termCols() + 2;
  const lines = [breadcrumb("Todos los comandos"), ""];
  for (const section of COMMANDS) {
    lines.push(`  ${bold(slate(section.section))}`);
    for (const [cmd, what] of section.rows) {
      const name = cmd.startsWith(" ") ? slate(cmd) : silver(cmd);
      // Narrow terminal: the description goes under its command instead of being cut.
      if (wide) lines.push(`    ${padVis(name, width)}${mist(what)}`);
      else lines.push(`    ${name}`, `        ${mist(what)}`);
    }
    lines.push("");
  }
  lines.push(`  ${slate("En el menú:")} ${silver("m")} ${slate("cambia el modelo,")} ${silver("?")} ${slate("muestra esta pantalla")}`);
  lines.push(`  ${slate("y abajo ves el comando de cada fila.")}`);
  return lines;
}

async function interactiveMenu(): Promise<number> {
  const cursor = { index: 0 };
  let notice: string | undefined;
  for (;;) {
    const settings = await loadSettings();
    const gateway = new Gateway(settings);
    // Read-only quick probe (<200ms target): never starts GPU, never fails the menu if offline.
    const [installedBins, account, gpu, catalog, chat] = await Promise.all([
      Promise.all(agents.map(async (a) => Boolean(await locate(a)))),
      settings.api_key ? gateway.balance().catch(() => undefined) : Promise.resolve(undefined),
      settings.api_key ? gateway.gpuStatus().catch(() => undefined) : Promise.resolve(undefined),
      gateway.models().then((list) => list.data, () => undefined),
      settings.model ? Promise.resolve(undefined) : gateway.chatModels(),
    ]);

    const gpuLabel = gpu?.state === "ready" ? "activa" : "reposo";
    const cwd = process.cwd().replace(homedir(), "~");
    const activeId = activeModelId(settings, catalog, chat?.default);
    const active = catalog?.find((m) => m.id === activeId);
    const modelName = active?.label || activeId || "del servidor";
    const canResume = installedBins[agents.findIndex((a) => a.id === "codex")] || installedBins[agents.findIndex((a) => a.id === "claude")];

    const accountItems = [
      ...(!account ? [{
        value: "login",
        label: "Iniciar sesión",
        section: "CUENTA Y SALDO",
        right: amber("En tu navegador · código XXXX-XXXX"),
      }] : []),
      {
        value: "saldo",
        label: "Consultar saldo",
        ...(account ? { section: "CUENTA Y SALDO" } : {}),
        right: account
          ? `${bold(emerald(`${money(account.balance_mxn)} MXN`))} ${mist("disponibles")}`
          : slate("Ver balance y último uso"),
      },
      {
        value: "recargar",
        label: "Recargar con CoDi",
        right: mist("Push al celular o QR · 0% comisión"),
      },
      {
        value: "config",
        label: "Configuración",
        right: slate("Doctor, modelos y sesión"),
      },
    ];
    const shownNotice = notice;
    notice = undefined;
    // Rows, section titles, gaps, the command line and the footer: the emblem goes when they would not fit.
    const menuRows = agents.length + 1 + accountItems.length + 5 + 3;

    const choice = await select("", [
      ...agents.map((agent, i) => ({
        value: agent.id as string,
        label: agent.name,
        ...(i === 0 ? { section: "AGENTES DE CÓDIGO" } : {}),
        right: agent.unsupported
          ? `${padVis(slate(installedBins[i] ? "○ instalado" : "○ no instalado"), 16)}${slate("Aún no se conecta (solo API de Gemini)")}`
          : installedBins[i]
            ? `${padVis(emerald("● listo"), 16)}${mist("Clabe402 · MXN")}`
            : `${padVis(slate("○ no instalado"), 16)}${slate(truncVis(agent.install(process.platform)[0] ?? "", 28))}`,
      })),
      {
        value: "seguir",
        label: "Retomar tarea",
        gapBefore: true,
        right: canResume
          ? mist("Tu última sesión de Codex o Claude Code aquí")
          : slate("Necesita Codex o Claude Code"),
      },
      ...accountItems,
    ], {
      headerLines: (w, h) => {
        const header = (compact: boolean) => renderHeaderMinimal({
          version: VERSION,
          ...(account ? { handle: account.handle, balanceMxn: account.balance_mxn } : {}),
          modelName,
          modelKey: "m",
          gpuLabel,
          ...(shownNotice ? { notice: shownNotice } : {}),
          cwd,
          width: w,
          compact,
        });
        const full = [...header(false), ""];
        return full.length + menuRows + 1 <= h ? full : header(true);
      },
      labelWidth: 19,
      cursor,
      keys: { m: "modelo", M: "modelo", "?": "comandos" },
      command: (value) => commandFor(value, activeId),
      footer: "↑/↓ mover  ·  Enter abrir  ·  m modelo  ·  ? comandos  ·  Esc salir",
      footerRight: "clabe402.xyz",
      fullScreen: true,
    });

    if (choice === "comandos") {
      await showScreen(commandScreen());
      continue;
    }
    if (choice === "modelo") {
      try {
        const picked = await chooseModel(settings, "guardar");
        if (picked) notice = `${emerald("✓")} ${mist("Las apps abrirán con")} ${silver(picked)}${slate(`  ·  clabe402 modelos --usar ${picked}`)}`;
      } catch (error) {
        if (error instanceof Exit) throw error;
        notice = `${red("✗")} ${mist("No pude leer los modelos del servidor. Revisa tu conexión e inténtalo otra vez.")}`;
      }
      continue;
    }
    if (choice === "login") {
      await linkDevice(settings, "menu");
      continue;
    }
    if (choice === "seguir") {
      const apps = agents.filter((a, i) => (a.id === "codex" || a.id === "claude") && installedBins[i]);
      if (!apps.length) {
        installHelp(agents[0]!);
        return 4;
      }
      await ensureSession(settings, "menu");
      const model = await chooseModel(await loadSettings(), "retomar");
      if (!model) continue;
      let app = apps[0]!;
      if (apps.length > 1) {
        const picked = await select("¿Con qué app retomas la tarea?", apps.map((a) => ({
          value: a.id as string,
          label: a.name,
          hint: a.id === "codex" ? "Tu última sesión de Codex en esta carpeta" : "Tu última conversación de Claude Code en esta carpeta",
        })), {
          keys: { "\x1b": BACK },
          command: (value) => commandFor(value === "claude" ? "seguir-claude" : "seguir", model),
          headerLines: (w) => [breadcrumb("Retomar tarea", slate(`· ${model}`), w), ""],
          labelWidth: 16,
          footer: "↑/↓ mover  ·  Enter retomar  ·  Esc volver",
          footerRight: "clabe402.xyz",
          fullScreen: true,
        });
        if (picked === BACK) continue;
        app = findAgent(picked)!;
      }
      return cmdContinue(new Map<string, string | true>([["modelo", model], ...(app.id === "claude" ? [["claude", true] as [string, true]] : [])]));
    }
    const agent = findAgent(choice);
    if (agent?.unsupported) {
      await showScreen([
        breadcrumb(agent.name),
        "",
        ...agent.unsupported.map((line, i) => i === 0 ? `  ${amber("!")} ${silver(line)}` : line ? `    ${mist(line)}` : ""),
        "",
        `    ${slate("Más información:")} ${mist(agent.docs)}`,
      ]);
      continue;
    }
    if (agent) return runAgent(agent, []);
    if (choice === "saldo") {
      if (!settings.api_key) await ensureSession(settings, "menu");
      await cmdBalance();
      return 0;
    }
    if (choice === "recargar") {
      const session = await ensureSession(settings, "menu");
      const cfg = await gateway.publicConfig();
      say(breadcrumb("Recargar saldo con CoDi", amber("(0% comisión)")));
      say();
      const picked = await selectCodiCharge({
        allowCent: cfg.allow_test_cent,
        defaultMethod: settings.phone ? "push" : "qr",
      });
      let amount = picked.amount === "otro"
        ? Number((await ask(`  ${mist("Monto en MXN (10, 20 o 50):")} `)).trim())
        : picked.amount;
      if (![10, 20, 50, 0.01].includes(amount)) fail("El monto debe ser 10, 20 o 50 MXN.");
      let phone: string | undefined;
      if (picked.method === "push") {
        phone = settings.phone ?? (await ask(`  ${mist("Tu celular de 10 dígitos para CoDi:")} `)).replace(/\D/g, "").slice(-10);
        if (phone.length !== 10) fail("El celular debe tener 10 dígitos.");
        if (!settings.phone) await saveSettings({ phone });
      }
      const paid = await topup(new Gateway(settings), amount, phone, session.account);
      return paid === null ? 2 : 0;
    }
    const action = await select("Configuración", [
      { value: "uso", label: "Uso de hoy", hint: "Consumo en MXN y tokens del día" },
      { value: "doctor", label: "Revisar mi instalación", hint: "Diagnóstico de API, GPU y agentes" },
      { value: "modelos", label: "Ver modelos", hint: "Catálogo y precios en MXN" },
      { value: "cambiar-modelo", label: "Cambiar modelo", hint: `Ahora: ${modelName}` },
      { value: "otra-cuenta", label: "Entrar con otra cuenta", hint: "Vincular en tu navegador" },
      { value: "logout", label: "Cerrar sesión" },
    ] as const, {
      headerLines: (w) => [breadcrumb("Configuración", undefined, w), ""],
      labelWidth: 26,
      keys: { "\x1b": BACK },
      command: (value) => commandFor(value),
      footer: "↑/↓ mover  ·  1-6 atajo  ·  Enter abrir  ·  Esc volver",
      footerRight: "clabe402.xyz",
      fullScreen: true,
    });
    if (action === BACK) continue;
    if (action === "cambiar-modelo") {
      const picked = await chooseModel(settings, "guardar");
      if (picked) notice = `${emerald("✓")} ${mist("Las apps abrirán con")} ${silver(picked)}`;
      continue;
    }
    if (action === "uso") await cmdUsage();
    else if (action === "doctor") await cmdDoctor();
    else if (action === "modelos") await cmdModels(new Map());
    else if (action === "otra-cuenta") await cmdLogin(new Map([["vincular", true]]));
    else await cmdLogout();
    return 0;
  }
}

const help = `${bold("clabe402")} · tus apps de programación con saldo en pesos (CoDi)

${COMMANDS.map((section) => section.rows.map(([cmd, what]) => `  ${padVis(cmd, 40)}${what}`).join("\n")).join("\n\n")}

  clabe402 login [--correo [EMAIL] | --vincular | --voucher | --llave | --demo] [--phone 55XXXXXXXX] [--url URL]
  clabe402 recargar [10|20|50] [--push [TEL] | --qr] [--centavo] [--esperar-gpu] [--seguir]

En el menú (clabe402): m cambia el modelo, ? muestra todos los comandos y abajo ves el comando de cada fila.
Config: ${configPath()}`;

async function main(argv: string[]): Promise<number> {
  const [rawCommand, ...rest] = argv;
  if (rawCommand === undefined) {
    if (interactive()) return interactiveMenu();
    say(help);
    return 0;
  }
  const command = rawCommand.replace(/^\//, "");
  const agent = findAgent(command);
  if (agent) return runAgent(agent, rest);
  const { flags, positional } = parseArgs(rest);
  switch (command) {
    case "login": await cmdLogin(flags); return 0;
    case "logout": await cmdLogout(); return 0;
    case "saldo": case "balance": await cmdBalance(); return 0;
    case "uso": case "usage": await cmdUsage(); return 0;
    case "statusline": await cmdStatusline(); return 0;
    case "recargar": case "topup": return await cmdTopup(positional, flags) ?? 0;
    case "gpu": await cmdGpu(); return 0;
    case "seguir": case "continue": return cmdContinue(flags);
    case "codex-setup": case "setup": await cmdSetup(flags); return 0;
    case "modelos": case "models": await cmdModels(flags); return 0;
    case "doctor": await cmdDoctor(); return 0;
    case "help": case "ayuda": case "--help": case "-h": say(help); return 0;
    case "version": case "--version": case "-v": say(VERSION); return 0;
    default: fail(`No conozco el comando "${rawCommand}".\n\n` + help);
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
