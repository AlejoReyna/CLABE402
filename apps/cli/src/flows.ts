import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import QRCode from "qrcode";
import { ApiError, Gateway, type Account, type Charge } from "./api.js";
import {
  SPINNER, amber, bold, box, crimson, emerald, fail, liveBlock, mist, mmss, money, padVis, progressBar,
  say, silver, slate, stripAnsi, tty, visLen,
} from "./ui.js";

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

async function qrLines(charge: Charge): Promise<string[] | undefined> {
  if (!charge.qr_payload) return undefined;
  if (tty && !process.env.CLABE402_QR_IMAGE) {
    const raw = await QRCode.toString(charge.qr_payload, { type: "terminal", small: true, errorCorrectionLevel: "L" });
    return raw.trimEnd().split("\n").map((l) => l.trimEnd()).filter(Boolean);
  }
  // Inside Codex (`!clabe402 …`) only the last lines of output are visible, so the QR opens as an image.
  const file = join(tmpdir(), `clabe402-codi-${charge.id.slice(0, 8)}.png`);
  await QRCode.toFile(file, charge.qr_payload, { width: 560, margin: 3, errorCorrectionLevel: "M" });
  say(openExternal(file)
    ? `CLABE402 | qr_archivo=${file} | tip=escanea el QR en la ventana abierta`
    : `CLABE402 | qr_archivo=${file} | tip=abre el archivo y escanealo con tu banco`);
  return undefined;
}

export async function showQr(charge: Charge) {
  const lines = await qrLines(charge);
  if (lines) for (const line of lines) say("  " + line);
}

/** Shows a CoDi charge (QR or push) and waits for the real payment event. Resolves with the new balance or null. */
export async function payCharge(gateway: Gateway, charge: Charge, cursor: string, phone?: string, previous = "0") {
  const ref = charge.id.slice(0, 10);
  const amtNum = Number(charge.amount_mxn).toFixed(2);
  const amtStr = `$${amtNum} MXN`;
  const deadline = charge.expires_at ? Date.parse(charge.expires_at) : Date.now() + 6 * 60_000;

  if (!tty) {
    say(`CLABE402 | cobro=${ref} | monto=${amtNum} MXN | metodo=${charge.method} | comision=0.00 MXN | estado=esperando`);
    if (charge.method === "push") {
      say(`CLABE402 | tip=autoriza la notificacion push en tu app bancaria (cel=..${phone?.slice(-4) ?? ""})`);
    } else {
      await qrLines(charge);
    }
    const balance = await gateway.waitForPayment(charge.id, cursor, deadline);
    if (balance === null) {
      say(`CLABE402 | cobro=${ref} | estado=vencido`);
      return null;
    }
    const finalBal = Number(balance || previous).toFixed(2);
    say(`CLABE402 | cobro=${ref} | estado=acreditado | saldo=${finalBal} MXN`);
    return balance;
  }

  const qr = charge.method === "qr" ? await qrLines(charge) : undefined;
  const block = liveBlock();
  let spin = 0;

  const renderCard = () => {
    const sp = SPINNER[spin % SPINNER.length]!;
    const rem = mmss(deadline - Date.now());
    const title = `Cobro CoDi · ${amtStr}`;
    let body: string[];

    if (charge.method === "push") {
      const tail = phone ? `••${phone.slice(-4)}` : "tu celular";
      body = [
        "",
        `   ${silver("Notificación push enviada a tu celular terminado en")} ${bold(amber(tail))}`,
        `   ${mist(`Concepto: CLABE402 · Ref: ${ref} · Comisión:`)} ${emerald("$0.00 MXN")}`,
        "",
        `   ${amber(sp)} ${padVis(mist("Esperando autorización en tu app bancaria…"), 52)} ${bold(amber(rem))}`,
        "",
      ];
    } else if (qr && qr.length > 0 && Math.max(...qr.map((r) => visLen(r))) <= 32) {
      const qrW = Math.max(...qr.map((r) => visLen(r)));
      const info = [
        bold(silver("Escanea con tu app bancaria MX")),
        `${mist("Monto:")}    ${bold(emerald(amtStr))}`,
        `${mist("Comisión:")} ${emerald("$0.00 MXN (CoDi)")}`,
        `${mist("Ref:")}      ${slate(ref)}`,
        "",
        `${amber(sp)} ${mist("Esperando pago…")}  ${bold(amber(rem))}`,
      ];
      const rows = Math.max(qr.length, info.length);
      body = Array.from({ length: rows }, (_, i) => {
        const left = padVis(silver(stripAnsi(qr[i] ?? "")), qrW);
        const right = info[i] ?? "";
        return `   ${left}   ${right}`;
      });
    } else {
      body = [
        ...(qr ? qr.map((r) => `   ${silver(stripAnsi(r))}`) : []),
        "",
        `   ${mist("Monto:")} ${bold(emerald(amtStr))}  ${slate("·")}  ${mist("Comisión:")} ${emerald("$0.00 MXN")}  ${slate("·")}  ${slate("Ref " + ref)}`,
        `   ${amber(sp)} ${padVis(mist("Esperando confirmación de pago…"), 52)} ${bold(amber(rem))}`,
      ];
    }

    return [
      ...box(title, body),
      `  ${slate("Autoriza en tu banco · Ctrl+C cancelar")}`,
    ];
  };

  block.update(renderCard());
  const timer = setInterval(() => {
    spin++;
    block.update(renderCard());
  }, 110);

  const balance = await gateway.waitForPayment(charge.id, cursor, deadline).finally(() => clearInterval(timer));
  if (balance === null) {
    block.done(`  ${crimson("✗")} El cobro venció sin pago. Corre ${silver("clabe402 recargar")} otra vez.`);
    return null;
  }
  const finalBal = money(balance || previous);
  block.done([
    `  ${bold(emerald("✓ Pago CoDi acreditado"))} ${slate("·")} ${bold(emerald("+" + amtStr))}  ${mist("(comisión $0.00)")}`,
    `    ${mist("Saldo nuevo:")} ${bold(emerald(finalBal + " MXN"))}  ${slate("·")}  ${slate("Ref " + ref)}`,
  ]);
  return balance;
}

/** A top-up of an existing account: only after the user chose it (no automatic charges). */
export async function topup(gateway: Gateway, amount: number, phone: string | undefined, before?: Account) {
  const account = before ?? await gateway.balance();
  const charge = await gateway.createCharge(amount, phone);
  return payCharge(gateway, charge, account.event_cursor, phone, account.balance_mxn);
}

export type GpuWaitOptions = {
  maxMs?: number;
  modelLabel?: string;
  agentName?: string;
  balanceMxn?: string;
};

/**
 * Waits until the gateway reports the GPU ready from a probe that finished after `since`. It uses
 * POST /v1/warmup, which starts the GPU only for an account that can pay: call it only when the user is about
 * to use a model (launching an agent, `gpu`, `recargar --esperar-gpu`), never from menus, balance or doctor.
 */
export async function waitForGpu(gateway: Gateway, maxOrOpts?: number | GpuWaitOptions) {
  const opts: GpuWaitOptions = typeof maxOrOpts === "number" ? { maxMs: maxOrOpts } : (maxOrOpts ?? {});
  const maxMs = opts.maxMs ?? Number(process.env.CLABE402_GPU_WAIT_MS ?? 8 * 60_000);
  const pollMs = Number(process.env.CLABE402_GPU_POLL_MS ?? 7_000);
  const since = Date.now();
  const block = liveBlock();
  let spin = 0;
  let lastModel = opts.modelLabel ?? "GPU dedicada";

  const renderGpuCard = () => {
    const elapsedMs = Date.now() - since;
    const pct = Math.min(95, Math.max(8, Math.round((elapsedMs / 150_000) * 100)));
    const sp = SPINNER[spin % SPINNER.length]!;
    const card = box("GPU dedicada · Google Cloud Run", [
      `  ${mist("Modelo:")}   ${bold(silver(lastModel))} ${slate("(pesos abiertos)")}`,
      `  ${mist("Estado:")}   ${amber(sp)} ${padVis(mist("Encendiendo instancia GPU…"), 36)} ${amber(mmss(elapsedMs))} ${slate("/ ~02:30")}`,
      `  ${mist("Progreso:")} ${progressBar(pct, 24)}  ${bold(silver(String(pct).padStart(2, " ") + "%"))}`,
    ]);
    const balNote = opts.balanceMxn
      ? `  ${mist("Tu saldo")} ${bold(emerald("(" + money(opts.balanceMxn) + " MXN)"))} ${mist("no se descuenta mientras arranca la GPU.")}`
      : `  ${mist("Tu saldo no se descuenta mientras arranca la GPU.")}`;
    return [...card, "", balNote];
  };

  let spinTimer: ReturnType<typeof setInterval> | undefined;
  if (tty) {
    block.update(renderGpuCard());
    spinTimer = setInterval(() => {
      spin++;
      block.update(renderGpuCard());
    }, 110);
  }

  try {
    for (;;) {
      let status: Awaited<ReturnType<Gateway["warmup"]>> | undefined;
      try {
        status = await gateway.warmup();
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 429) throw error;
      }
      if (status?.model) lastModel = opts.modelLabel ?? status.model;
      const fresh = status?.checked_at ? Date.parse(status.checked_at) >= since - 1_000 : Date.now() - since > 35_000;
      if (status?.needs_balance) {
        block.done(tty
          ? `  ${crimson("✗")} La GPU se enciende solo para cuentas con saldo. Recarga con ${silver("clabe402 recargar")}.`
          : "✗ La GPU se enciende solo para cuentas con saldo. Recarga con `clabe402 recargar`.");
        return false;
      }
      if (status?.status === "ready" && fresh) {
        const secs = Math.max(1, Math.round((Date.now() - since) / 1000));
        if (tty) {
          const suffix = opts.agentName
            ? ` ${slate("·")} ${silver(`Abriendo ${opts.agentName} con ${lastModel}…`)}`
            : ` ${slate("·")} ${silver(lastModel)}`;
          block.done(`  ${bold(emerald(`✓ GPU lista en ${secs}s`))}${suffix}`);
        } else {
          block.done(`✓ GPU lista (${status.model}) en ${mmss(Date.now() - since)}`);
        }
        return true;
      }
      if (Date.now() - since > maxMs) {
        block.done(tty
          ? `  ${crimson("✗")} La GPU no respondió en ${mmss(maxMs)}. Reintenta ${silver("clabe402 gpu")} en un momento.`
          : `✗ La GPU no respondió en ${mmss(maxMs)}. Reintenta \`clabe402 gpu\` en un momento.`);
        return false;
      }
      if (!tty) {
        block.update([], `GPU arrancando… ${mmss(Date.now() - since)} (normal: ~02:30)`);
      }
      await new Promise((resolve) => setTimeout(resolve, pollMs));
    }
  } finally {
    if (spinTimer) clearInterval(spinTimer);
  }
}

export function explainError(error: unknown): never {
  if (error instanceof ApiError) {
    return fail(error.status === 401 ? "La llave no es válida para este gateway. Corre `clabe402 login`." : error.message);
  }
  throw error;
}
