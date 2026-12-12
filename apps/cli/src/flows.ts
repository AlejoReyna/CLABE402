import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import QRCode from "qrcode";
import { ApiError, Gateway, type Account, type Charge } from "./api.js";
import { bold, dim, fail, gold, green, mmss, money, red, say, ticker, tty } from "./ui.js";

/** Opens a file or an https URL with the OS handler. Never through a shell; CLABE402_NO_OPEN turns it off. */
export function openExternal(target: string) {
  if (process.env.CLABE402_NO_OPEN) return false;
  const opener = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  try {
    const child = spawn(opener, [target], { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
    return true;
  } catch {
    return false;
  }
}

export async function showQr(charge: Charge) {
  if (!charge.qr_payload) return;
  if (tty && !process.env.CLABE402_QR_IMAGE) {
    say(await QRCode.toString(charge.qr_payload, { type: "terminal", small: true, errorCorrectionLevel: "L" }));
    return;
  }
  // Inside Codex (`!clabe402 …`) only the last lines of output are visible, so the QR opens as an image.
  const file = join(tmpdir(), `clabe402-codi-${charge.id.slice(0, 8)}.png`);
  await QRCode.toFile(file, charge.qr_payload, { width: 560, margin: 3, errorCorrectionLevel: "M" });
  say(openExternal(file) ? `QR CoDi abierto en una ventana (${file}). Escanéalo con la app de tu banco.`
    : `QR CoDi guardado en ${file}. Ábrelo y escanéalo con la app de tu banco.`);
}

/** Shows a CoDi charge (QR or push) and waits for the real payment event. Resolves with the new balance or null. */
export async function payCharge(gateway: Gateway, charge: Charge, cursor: string, phone?: string, previous = "0") {
  if (charge.method === "push") {
    say(`  Te mandamos la solicitud de cobro CoDi al …${phone?.slice(-4) ?? ""}. Autorízala en la app de tu banco.`);
  } else {
    await showQr(charge);
  }
  const deadline = charge.expires_at ? Date.parse(charge.expires_at) : Date.now() + 6 * 60_000;
  const line = ticker();
  const started = Date.now();
  const timer = setInterval(() => line.update(gold("◌ ") + `Esperando tu pago… ${mmss(Date.now() - started)}`
    + dim(` (vence en ${mmss(deadline - Date.now())})`)), 1_000);
  line.update(gold("◌ ") + "Esperando tu pago…");
  const balance = await gateway.waitForPayment(charge.id, cursor, deadline).finally(() => clearInterval(timer));
  if (balance === null) {
    line.done(red("✗ ") + "El cobro venció sin pago. Corre `clabe402 recargar` otra vez.");
    return null;
  }
  line.done(green("✓ ") + `Pago recibido · saldo ${money(balance || previous)} MXN`);
  return balance;
}

/** A top-up of an existing account: only after the user chose it (no automatic charges). */
export async function topup(gateway: Gateway, amount: number, phone: string | undefined, before?: Account) {
  const account = before ?? await gateway.balance();
  const charge = await gateway.createCharge(amount, phone);
  say(gold("● ") + bold(`Recarga de ${money(charge.amount_mxn)} MXN con CoDi`) + dim(` · saldo actual ${money(account.balance_mxn)}`));
  return payCharge(gateway, charge, account.event_cursor, phone, account.balance_mxn);
}

/**
 * Waits until the gateway reports the GPU ready from a probe that finished after `since`. It uses
 * POST /v1/warmup, which starts the GPU only for an account that can pay: call it only when the user is about
 * to use a model (launching an agent, `gpu`, `recargar --esperar-gpu`), never from menus, balance or doctor.
 */
export async function waitForGpu(gateway: Gateway, maxMs = Number(process.env.CLABE402_GPU_WAIT_MS ?? 8 * 60_000)) {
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
    if (status?.status === "ready" && fresh) {
      line.done(green("✓ ") + `GPU lista (${status.model}) en ${mmss(Date.now() - since)}`);
      return true;
    }
    if (Date.now() - since > maxMs) {
      line.done(red("✗ ") + "La GPU no respondió en " + mmss(maxMs) + ". Reintenta `clabe402 gpu` en un momento.");
      return false;
    }
    line.update(gold("◌ ") + `GPU arrancando… ${mmss(Date.now() - since)} ${dim("(normal: ~2:30)")}`);
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.CLABE402_GPU_POLL_MS ?? 7_000)));
  }
}

export function explainError(error: unknown): never {
  if (error instanceof ApiError) {
    return fail(error.status === 401 ? "La llave no es válida para este gateway. Corre `clabe402 login`." : error.message);
  }
  throw error;
}
