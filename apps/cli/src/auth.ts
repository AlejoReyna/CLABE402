import { ApiError, Gateway, type Account } from "./api.js";
import { forgetCredentials, saveSettings, type CredentialSource, type Settings } from "./config.js";
import { openExternal, payCharge } from "./flows.js";
import {
  Exit, SPINNER, amber, ask, bold, box, breadcrumb, emerald, fail, interactive, liveBlock, mist, mmss,
  nonInteractiveHint, readSecret, say, select, silver, slate, tty, underline, warn,
} from "./ui.js";

export type Session = { apiKey: string; account: Account; source?: CredentialSource; fresh: boolean };

export const KEY_PATTERN = /^sk-refill-[\w-]{43}$/;
const USER_CODE = /^[A-Z]{4}-[A-Z]{4}$/;

async function store(settings: Settings, apiKey: string, source: CredentialSource) {
  settings.api_key = apiKey;
  settings.credential_source = source;
  settings.key_from_env = false;
  await saveSettings({ url: settings.url, api_key: apiKey, credential_source: source });
}

/**
 * Reuses the saved key when the gateway still accepts it. A revoked or deleted key is forgotten (unless it
 * comes from CLABE402_API_KEY) and the user chooses how to get in again.
 */
export async function ensureSession(settings: Settings, client: string): Promise<Session> {
  if (settings.api_key) {
    try {
      const account = await new Gateway(settings).balance();
      return { apiKey: settings.api_key, account, ...(settings.credential_source ? { source: settings.credential_source } : {}), fresh: false };
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401) throw error;
      if (settings.key_from_env) fail("La llave de CLABE402_API_KEY no es válida para este gateway.");
      warn(`  ${amber("!")} ${mist("Tu sesión guardada ya no es válida (se cerró o se revocó). Vuelve a entrar.")}`);
      await forgetCredentials();
      delete settings.api_key;
      delete settings.credential_source;
    }
  }
  if (!interactive()) fail(`No hay sesión de Clabe402 en esta computadora. ${nonInteractiveHint}`, 2);
  return chooseAccess(settings, client);
}

export async function chooseAccess(settings: Settings, client: string): Promise<Session> {
  return linkDevice(settings, client);
}

/** Sign in or create a new account via 6-digit email OTP (same flow as the web platform). */
export async function emailLogin(settings: Settings, initialEmail?: string): Promise<Session> {
  if (tty) {
    say(breadcrumb("Acceso a tu cuenta"));
    say();
    say(`  ${bold(silver("Entrar o crear cuenta con correo"))}`);
  }
  const email = (initialEmail ?? await ask(`  ${mist("Correo:")} `)).trim().toLowerCase();
  if (!email || !email.includes("@")) fail("Escribe un correo válido.");
  const gateway = new Gateway({ url: settings.url });
  let sent;
  try {
    sent = await gateway.requestEmailCode(email);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      fail("Este servidor de Clabe402 no tiene activado el inicio de sesión por correo.");
    }
    throw error;
  }
  say(`  ${emerald("✓")} ${mist(`Código OTP de 6 dígitos enviado a`)} ${amber(sent.email_masked)} ${slate(`(vence en ${sent.expires_in_minutes} min).`)}`);
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = (await ask(`  ${mist("Ingresa el código de 6 dígitos:")} `)).replace(/\D/g, "");
    if (!/^\d{6}$/.test(code)) {
      warn(`  ${amber("!")} ${mist("El código debe tener 6 dígitos.")}`);
      continue;
    }
    try {
      const verified = await gateway.verifyEmailCode(email, code);
      await store(settings, verified.api_key, "email");
      const account = await new Gateway(settings).balance();
      say(`  ${emerald("✓")} ${silver(verified.created ? `Cuenta creada: @${account.handle}` : `Sesión iniciada: @${account.handle}`)}`);
      return { apiKey: verified.api_key, account, source: "email", fresh: true };
    } catch (error) {
      if (error instanceof ApiError && error.code === "invalid_code" && attempt < 4) {
        warn(`  ${amber("!")} ${mist(error.message)}`);
        continue;
      }
      throw error;
    }
  }
  throw new Exit("Demasiados intentos con código inválido. Vuelve a correr `clabe402 login --correo`.", 1);
}

export async function redeemVoucher(settings: Settings, code: string): Promise<Session> {
  const clean = code.trim().toUpperCase();
  if (!clean) fail("No escribiste un voucher.");
  const redeemed = await new Gateway({ url: settings.url }).redeem(clean);
  await store(settings, redeemed.api_key, "voucher");
  const account = await new Gateway(settings).balance();
  say(`  ${emerald("✓")} ${silver("Voucher canjeado")}`);
  return { apiKey: redeemed.api_key, account, source: "voucher", fresh: true };
}

export async function useApiKey(settings: Settings, key: string): Promise<Session> {
  const clean = key.trim();
  if (!KEY_PATTERN.test(clean)) fail("Eso no parece una API key de Clabe402 (sk-refill-…).");
  const account = await new Gateway({ url: settings.url, api_key: clean }).balance();
  await store(settings, clean, "api_key");
  say(`  ${emerald("✓")} ${silver(`Sesión de @${account.handle}`)}`);
  return { apiKey: clean, account, source: "api_key", fresh: true };
}

/** The same sign-up as the home page: a new account that opens with a $0.01 CoDi payment (bonus rules apply). */
async function signupWithCodi(settings: Settings): Promise<Session> {
  if (tty) {
    say(breadcrumb("Acceso anticipado con CoDi", amber("($0.01 MXN)")));
    say();
  }
  const phone = (await ask(`  ${mist("Tu celular de 10 dígitos para CoDi:")} `)).replace(/\D/g, "").slice(-10);
  if (phone.length !== 10) fail("El celular debe tener 10 dígitos.");
  const method = await select("¿Cómo quieres pagar?", [
    { value: "push", label: "Notificación push al celular", hint: "Llega directo a tu app bancaria" },
    { value: "qr", label: "Código QR en terminal", hint: "Escanea desde cualquier banco MX" },
  ] as const, { labelWidth: 30, clearOnSelect: true });
  let started;
  try {
    started = await new Gateway({ url: settings.url }).earlyAccessCodi(method, phone);
  } catch (error) {
    if (error instanceof ApiError && ["promo_slot_taken", "promo_sold_out", "promo_phone_used", "promo_already_redeemed"].includes(error.code)) {
      warn(`  ${amber("!")} ${mist("El acceso promocional de $0.01 ya no está disponible para este método/celular.")}`);
      if (interactive()) {
        say(`  ${slate("Entra o crea tu cuenta con correo para recargar con CoDi normalmente.")}`);
        say();
        return emailLogin(settings);
      }
      fail("Crea tu cuenta con `clabe402 login --correo` y luego recarga con `clabe402 recargar`.");
    }
    throw error;
  }
  await store(settings, started.api_key, "codi");
  const gateway = new Gateway(settings);
  const before = await gateway.balance();
  const paid = await payCharge(gateway, started.charge, before.event_cursor, phone, before.balance_mxn);
  if (paid === null) throw new Exit("El cobro venció sin pago. Vuelve a intentarlo con `clabe402`.", 2);
  return { apiKey: started.api_key, account: await gateway.balance(), source: "codi", fresh: true };
}

/**
 * Device authorization: the terminal gets its own revocable key for the account the browser approves. The
 * secret device_code never leaves this process except in POST bodies; the browser only sees the short code.
 */
export async function linkDevice(settings: Settings, client: string): Promise<Session> {
  const gateway = new Gateway({ url: settings.url });
  let start;
  try {
    start = await gateway.deviceAuthorize(client);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      fail("Este servidor de Clabe402 todavía no permite vincular desde el navegador. Usa tu correo, un voucher o tu API key.");
    }
    throw error;
  }
  if (!USER_CODE.test(start.user_code)) fail("El servidor mandó un código de vinculación inválido.");
  // Built here from the configured gateway, not taken from the response, so nothing else can be opened.
  const basePage = `${settings.url}/vincular`;
  const page = `${basePage}#${start.user_code}`;
  openExternal(page);

  const block = liveBlock();
  const begun = Date.now();
  const deadline = begun + start.expires_in * 1000;
  let interval = Math.max(1, start.interval) * 1000;
  let cancelled = false;
  let spin = 0;

  const renderCard = () => {
    const sp = SPINNER[spin % SPINNER.length]!;
    const rem = mmss(deadline - Date.now());
    return [
      breadcrumb("Acceso a tu cuenta"),
      "",
      ...box("Vincular dispositivo", [
        "",
        `   ${mist("Abre:")}    ${underline(silver(basePage))}`,
        `   ${mist("Código:")}  ${bold(amber(start.user_code))}`,
        "",
        `   ${amber(sp)} ${mist("Esperando confirmación en el navegador…")}  ${slate(`(${rem})`)}`,
        "",
      ]),
      `  ${slate("Ctrl+C cancelar")}`,
    ];
  };

  if (tty) {
    block.update(renderCard());
  } else {
    say(`Código de vinculación: ${start.user_code} · abre ${basePage}`);
  }

  const spinTimer = tty ? setInterval(() => {
    spin++;
    block.update(renderCard());
  }, 110) : undefined;

  const onCancel = () => { cancelled = true; };
  process.on("SIGINT", onCancel);
  try {
    for (;;) {
      const wakeAt = Date.now() + interval;
      while (Date.now() < wakeAt && !cancelled) await new Promise((resolve) => setTimeout(resolve, Math.min(200, interval)));
      if (cancelled) {
        await gateway.deviceCancel(start.device_code).catch(() => undefined);
        block.done(`  ${slate("Vinculación cancelada.")}`);
        throw new Exit("Cancelado.", 130);
      }
      try {
        const token = await gateway.deviceToken(start.device_code);
        block.done(`  ${emerald("✓")} ${silver("Cuenta vinculada")}`);
        await store(settings, token.api_key, "device");
        return { apiKey: token.api_key, account: await new Gateway(settings).balance(), source: "device", fresh: true };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.code === "authorization_pending") continue;
        if (error.code === "slow_down") { interval += 5_000; continue; }
        block.clear();
        if (error.code === "access_denied") fail("Rechazaste la vinculación en el navegador. No se guardó nada.");
        if (error.code === "expired_token") fail("El código de vinculación venció. Corre el comando otra vez para pedir uno nuevo.");
        if (error.status === 0 && Date.now() < deadline) continue;
        throw error;
      }
    }
  } finally {
    if (spinTimer) clearInterval(spinTimer);
    process.off("SIGINT", onCancel);
  }
}
