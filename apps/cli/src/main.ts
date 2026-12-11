#!/usr/bin/env node
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import QRCode from "qrcode";
import { ApiError, Gateway, type Charge } from "./api.js";
import { configPath, loadSettings, saveSettings, type Settings } from "./config.js";
import {
  DEFAULT_MODEL, PROFILE, fitsWindow, handoffPrompt, lastSession, launchCodex, writeProfile,
} from "./codex.js";
import { claudeEnv, claudeFits, lastClaudeSession, launchClaude } from "./claude.js";

const tty = Boolean(process.stdout.isTTY);
const paint = (code: string) => (text: string) => tty && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;
const gold = paint("33");
const green = paint("32");
const dim = paint("2");
const red = paint("31");
const bold = paint("1");

const say = (line = "") => process.stdout.write(line + "\n");
const fail = (message: string): never => {
  process.stderr.write(red("✗ ") + message + "\n");
  process.exit(1);
};

function parseArgs(argv: string[]) {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
      const next = argv[i + 1];
      if (inline !== undefined) flags.set(name, inline);
      else if (next !== undefined && !next.startsWith("-") && valueFlags.has(name)) flags.set(name, argv[++i]!);
      else flags.set(name, true);
    } else positional.push(arg);
  }
  return { flags, positional };
}
const valueFlags = new Set(["url", "voucher", "phone", "push", "modelo", "model", "ventana", "mensaje"]);
const defaultPrompt = "Se acabó la cuota del modelo anterior y ya cambiaste a Clabe402. Sigue con la tarea donde te quedaste.";

const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const money = (value: string) => "$" + Number(value).toFixed(2);

/** One status line that redraws in a terminal and prints sparse lines when piped (e.g. inside Codex `!`). */
function ticker() {
  let lastPrinted = 0;
  let lastText = "";
  return {
    update(text: string) {
      if (tty) {
        process.stdout.write("\r\x1b[2K" + text);
      } else if (text.replace(/\d+:\d\d/g, "") !== lastText.replace(/\d+:\d\d/g, "") || Date.now() - lastPrinted > 20_000) {
        say(text);
        lastPrinted = Date.now();
      }
      lastText = text;
    },
    done(text: string) {
      if (tty) process.stdout.write("\r\x1b[2K");
      say(text);
    },
  };
}

async function readSecret(prompt: string) {
  if (!process.stdin.isTTY) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  process.stdout.write(prompt);
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  // Hide what the user types.
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => undefined;
  const answer = await new Promise<string>((resolve) => rl.question("", resolve));
  rl.close();
  say();
  return answer.trim();
}

function requireKey(settings: Settings) {
  if (!settings.api_key) fail("No hay llave. Corre `clabe402 login` (o define CLABE402_API_KEY).");
  return settings.api_key!;
}

function explain(error: unknown): never {
  if (error instanceof ApiError) {
    return fail(error.status === 401 ? "La llave no es válida para este gateway. Corre `clabe402 login`." : error.message);
  }
  return fail(error instanceof Error ? error.message : String(error));
}

function openFile(path: string) {
  if (process.env.CLABE402_NO_OPEN) return false;
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  try {
    spawn(opener, [path], { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
    return true;
  } catch {
    return false;
  }
}

async function showQr(charge: Charge) {
  if (!charge.qr_payload) return;
  if (tty && !process.env.CLABE402_QR_IMAGE) {
    say(await QRCode.toString(charge.qr_payload, { type: "terminal", small: true, errorCorrectionLevel: "L" }));
    return;
  }
  // Inside Codex (`!clabe402 …`) only the last lines of output are visible, so the QR opens as an image.
  const file = join(tmpdir(), `clabe402-codi-${charge.id.slice(0, 8)}.png`);
  await QRCode.toFile(file, charge.qr_payload, { width: 560, margin: 3, errorCorrectionLevel: "M" });
  say(openFile(file) ? `QR CoDi abierto en una ventana (${file}). Escanéalo con la app de tu banco.`
    : `QR CoDi guardado en ${file}. Ábrelo y escanéalo con la app de tu banco.`);
}

/** Waits until the gateway reports the GPU ready from a probe that finished after `since`. */
async function waitForGpu(gateway: Gateway, maxMs = 8 * 60_000) {
  const since = Date.now();
  const line = ticker();
  for (;;) {
    let status: Awaited<ReturnType<Gateway["warmup"]>> | undefined;
    try {
      status = await gateway.warmup();
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 429) throw error;
    }
    const fresh = status?.checked_at ? Date.parse(status.checked_at) >= since - 1_000 : Date.now() - since > 35_000;
    if (status?.needs_balance) {
      line.done(red("✗ ") + "La GPU se enciende solo para cuentas con saldo. Recarga con `clabe402 recargar`.");
      return false;
    }
    if (status?.wake_limited) {
      line.done(red("✗ ") + "Ya prendiste la GPU varias veces hoy y sigue apagada." +
        (status.alternative_model ? ` Usa el modelo ${status.alternative_model}, que responde ya.` : ""));
      return false;
    }
    if (status?.status === "ready" && fresh) {
      line.done(green("✓ ") + `GPU lista (${status.model}) en ${mmss(Date.now() - since)}`);
      return true;
    }
    if (Date.now() - since > maxMs) {
      line.done(red("✗ ") + "La GPU no respondió en " + mmss(maxMs) + ". Reintenta `clabe402 gpu` en un momento.");
      return false;
    }
    line.update(gold("◌ ") + `GPU arrancando… ${mmss(Date.now() - since)} ${dim("(normal: ~2:30)")}`);
    await new Promise((resolve) => setTimeout(resolve, 7_000));
  }
}

async function cmdLogin(flags: Map<string, string | true>) {
  const settings = await loadSettings();
  const url = typeof flags.get("url") === "string" ? String(flags.get("url")).replace(/\/+$/, "").replace(/\/v1$/, "") : settings.url;
  const gateway = new Gateway({ url });
  let key: string;
  let note = "";
  const voucher = flags.get("voucher");
  if (typeof voucher === "string") {
    const redeemed = await gateway.redeem(voucher.trim().toUpperCase()).catch(explain);
    key = redeemed.api_key;
    note = ` · saldo ${money(redeemed.balance_mxn)}`;
  } else if (flags.has("demo")) {
    key = (await gateway.demoSession().catch(explain)).api_key;
    note = " · cuenta de demo";
  } else {
    key = await readSecret("Pega tu llave sk-refill-… (no se muestra): ");
  }
  if (!/^sk-refill-[\w-]{20,}$/.test(key)) fail("Eso no parece una llave sk-refill-….");
  const account = await new Gateway({ url, api_key: key }).balance().catch(explain);
  const phone = typeof flags.get("phone") === "string" ? String(flags.get("phone")).replace(/\D/g, "").slice(-10) : undefined;
  if (phone !== undefined && phone.length !== 10) fail("El teléfono debe tener 10 dígitos.");
  const window = typeof flags.get("ventana") === "string" ? Number(flags.get("ventana")) : undefined;
  if (window !== undefined && !(window >= 4096)) fail("La ventana debe ser un número de tokens, por ejemplo 32768.");
  const path = await saveSettings({ url, api_key: key, ...(phone ? { phone } : {}), ...(window ? { context_window: window } : {}) });
  const profile = await writeProfile(url, undefined, window ?? settings.context_window);
  say(green("✓ ") + `Sesión de @${account.handle}${note} · saldo ${money(account.balance_mxn)}`);
  say(dim(`  Llave guardada en ${path} (permisos 600).`));
  say(dim(`  Perfil de Codex: ${profile.path}${profile.backup ? ` (respaldo en ${profile.backup})` : ""}`));
  if (phone) say(dim(`  Push CoDi al …${phone.slice(-4)}.`));
}

async function cmdBalance() {
  const settings = await loadSettings();
  requireKey(settings);
  const account = await new Gateway(settings).balance().catch(explain);
  say(`${bold(money(account.balance_mxn))} MXN · @${account.handle}`);
  const last = account.usage_stats?.last;
  if (last) say(dim(`Último pedido: ${last.model} · ${money(last.cost_mxn)}`));
  if (account.pending_charge) say(gold("Cobro pendiente: ") + money(account.pending_charge.amount_mxn));
}

async function cmdTopup(positional: string[], flags: Map<string, string | true>) {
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

  const before = await gateway.balance().catch(explain);
  const charge = await gateway.createCharge(amount, phone).catch(explain);
  say(gold("● ") + bold(`Recarga de ${money(charge.amount_mxn)} MXN con CoDi`) + dim(` · saldo actual ${money(before.balance_mxn)}`));
  if (charge.method === "push") {
    say(`  Te mandamos la solicitud de cobro CoDi al …${phone!.slice(-4)}. Autorízala en la app de tu banco.`);
  } else {
    await showQr(charge);
  }
  const deadline = charge.expires_at ? Date.parse(charge.expires_at) : Date.now() + 6 * 60_000;
  const line = ticker();
  const started = Date.now();
  const timer = setInterval(() => line.update(gold("◌ ") + `Esperando tu pago… ${mmss(Date.now() - started)}`
    + dim(` (vence en ${mmss(deadline - Date.now())})`)), 1_000);
  line.update(gold("◌ ") + "Esperando tu pago…");
  const balance = await gateway.waitForPayment(charge.id, before.event_cursor, deadline).finally(() => clearInterval(timer));
  if (balance === null) {
    line.done(red("✗ ") + "El cobro venció sin pago. Corre `clabe402 recargar` otra vez.");
    process.exit(2);
  }
  line.done(green("✓ ") + `Pago recibido · saldo ${money(balance || before.balance_mxn)} MXN`);
  say(dim("  La GPU ya se está prendiendo (la enciende el pago)."));
  if (flags.has("esperar-gpu") || flags.has("seguir")) {
    if (!await waitForGpu(gateway)) process.exit(3);
  }
  if (flags.has("seguir")) return cmdContinue(flags);
  say();
  say(bold("Siguiente: ") + `sal (Ctrl+C) y corre ${gold("clabe402 seguir")}` + dim(" (Codex)") + ` o ${gold("clabe402 seguir --claude")}` + dim(" (Claude Code) para retomar la tarea con Clabe402."));
}

async function cmdGpu() {
  const settings = await loadSettings();
  requireKey(settings);
  if (!await waitForGpu(new Gateway(settings))) process.exit(3);
}

async function cmdSetup(flags: Map<string, string | true>) {
  const settings = await loadSettings();
  const model = typeof flags.get("modelo") === "string" ? String(flags.get("modelo")) : DEFAULT_MODEL;
  const window = typeof flags.get("ventana") === "string" ? Number(flags.get("ventana")) : settings.context_window;
  const profile = await writeProfile(settings.url, model, window);
  say(green("✓ ") + `Perfil de Codex escrito en ${profile.path}`);
  if (profile.backup) say(dim(`  El anterior quedó en ${profile.backup}`));
  say(dim(`  Úsalo con: clabe402 seguir   (o CLABE402_API_KEY=… codex -p ${PROFILE})`));
}

async function cmdContinue(flags: Map<string, string | true>) {
  const settings = await loadSettings();
  const key = requireKey(settings);
  const gateway = new Gateway(settings);
  if (!flags.has("sin-esperar")) {
    if (!await waitForGpu(gateway)) process.exit(3);
  }
  if (flags.has("claude")) return continueClaude(settings, key, flags);
  await writeProfile(settings.url, undefined, settings.context_window);
  const prompt = typeof flags.get("mensaje") === "string" ? String(flags.get("mensaje")) : defaultPrompt;
  const session = await lastSession();
  if (!session || flags.has("nuevo")) {
    say(gold("● ") + "Abriendo Codex con el perfil clabe402.");
    process.exit(await launchCodex(["-p", PROFILE], key));
  }
  const { estimated, fits } = fitsWindow(session, settings.context_window);
  if ((fits && !flags.has("resumen")) || flags.has("resume")) {
    // Codex refuses to resume a thread under another provider ("Cannot change this thread's model provider"),
    // so a ChatGPT session is forked: same history, new thread on clabe402.
    const sameProvider = !session.provider || session.provider === PROFILE;
    say(gold("● ") + `${sameProvider ? "Retomando" : "Continuando"} tu sesión de Codex ${dim(session.id.slice(0, 8))} con Clabe402 ${dim(`(~${estimated} tokens de historial)`)}`);
    if (!sameProvider) say(dim(`  Era de ${session.provider}; Codex no deja cambiarla de proveedor, así que la copio (codex fork) con todo su historial.`));
    process.exit(await launchCodex([sameProvider ? "resume" : "fork", session.id, "-p", PROFILE, prompt], key));
  }
  say(gold("● ") + (flags.has("resumen") ? `Sesión ${dim(session.id.slice(0, 8))}: la paso como resumen, como pediste.`
    : `Tu sesión ${dim(session.id.slice(0, 8))} tiene ~${estimated} tokens y no cabe en la ventana de la GPU.`));
  say(dim("  Abro una sesión nueva con un resumen de la tarea (pedidos, últimos pasos y tu último mensaje)."));
  process.exit(await launchCodex(["-p", PROFILE, handoffPrompt(session)], key));
}

async function continueClaude(settings: Settings, key: string, flags: Map<string, string | true>) {
  const env = claudeEnv(settings.url, key, settings.context_window);
  const prompt = typeof flags.get("mensaje") === "string" ? String(flags.get("mensaje")) : defaultPrompt;
  const session = flags.has("nuevo") ? null : await lastClaudeSession();
  if (!session) {
    say(gold("● ") + "Abriendo Claude Code con Clabe402.");
    process.exit(await launchClaude([], env));
  }
  const { estimated, fits } = claudeFits(session, settings.context_window);
  if ((fits && !flags.has("resumen")) || flags.has("resume")) {
    say(gold("● ") + `Retomando tu conversación de Claude Code ${dim(session.id.slice(0, 8))} con Clabe402 ${dim(`(~${estimated} tokens de historial)`)}`);
    process.exit(await launchClaude(["--resume", session.id, prompt], env));
  }
  say(gold("● ") + (flags.has("resumen") ? `Conversación ${dim(session.id.slice(0, 8))}: la paso como resumen, como pediste.`
    : `Tu conversación ${dim(session.id.slice(0, 8))} tiene ~${estimated} tokens y no cabe en la ventana de la GPU (${settings.context_window}).`));
  say(dim("  Abro Claude Code nuevo con un resumen de la tarea (pedidos, últimos pasos y tu último mensaje)."));
  process.exit(await launchClaude([handoffPrompt(session)], env));
}

async function cmdModels() {
  const settings = await loadSettings();
  const list = await new Gateway(settings).models().catch(explain);
  for (const model of list.data) say(`${model.id}  ${dim(model.label)}`);
}

const help = `${bold("clabe402")} · recarga con CoDi y sigue programando con modelos abiertos

  clabe402 login [--voucher CODIGO | --demo] [--phone 55XXXXXXXX] [--url URL] [--ventana TOKENS]
  clabe402 saldo
  clabe402 recargar [10|20|50] [--push [TEL] | --qr] [--centavo] [--esperar-gpu] [--seguir]
  clabe402 gpu                    espera a que la GPU esté lista
  clabe402 seguir [--claude] [--resumen | --resume | --nuevo] [--mensaje TEXTO] [--sin-esperar]
  clabe402 codex-setup [--modelo ID] [--ventana TOKENS]
  clabe402 modelos

Dentro de Codex o Claude Code, cuando se te acabe el uso:  ${gold("!clabe402 recargar")}
Al confirmarse el pago la GPU se prende sola. Sal y corre ${gold("clabe402 seguir")} (Codex) o ${gold("clabe402 seguir --claude")}.
Config: ${configPath()}`;

async function main() {
  const [command = "help", ...rest] = process.argv.slice(2);
  const { flags, positional } = parseArgs(rest);
  switch (command) {
    case "login": return cmdLogin(flags);
    case "saldo": case "balance": return cmdBalance();
    case "recargar": case "topup": return cmdTopup(positional, flags);
    case "gpu": return cmdGpu();
    case "seguir": case "continue": return cmdContinue(flags);
    case "codex-setup": case "setup": return cmdSetup(flags);
    case "modelos": case "models": return cmdModels();
    case "help": case "--help": case "-h": return say(help);
    default: fail(`No conozco el comando "${command}".\n\n` + help);
  }
}

main().catch(explain);
