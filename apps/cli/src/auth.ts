import { ApiError, Gateway, type Account } from "./api.js";
import { forgetCredentials, saveSettings, type CredentialSource, type Settings } from "./config.js";
import { openExternal, payCharge } from "./flows.js";
import { Exit, ask, dim, fail, gold, green, interactive, nonInteractiveHint, readSecret, say, select, ticker, warn, mmss } from "./ui.js";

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
      warn(gold("! ") + "Tu sesión guardada ya no es válida (se cerró o se revocó). Vuelve a entrar.");
      await forgetCredentials();
      delete settings.api_key;
      delete settings.credential_source;
    }
  }
  if (!interactive()) fail(`No hay sesión de Clabe402 en esta computadora. ${nonInteractiveHint}`, 2);
  return chooseAccess(settings, client);
}

export async function chooseAccess(settings: Settings, client: string): Promise<Session> {
  const how = await select("¿Cómo quieres acceder?", [
    { value: "device", label: "Vincular con mi cuenta de Clabe402", hint: "en tu navegador" },
    { value: "voucher", label: "Canjear un voucher" },
    { value: "key", label: "Usar mi API key" },
    { value: "codi", label: "Recargar con CoDi", hint: "cuenta nueva" },
  ] as const);
  say();
  if (how === "device") return linkDevice(settings, client);
  if (how === "voucher") return redeemVoucher(settings, await readSecret("Escribe tu voucher (no se muestra): "));
  if (how === "key") return useApiKey(settings, await readSecret("Pega tu API key sk-refill-… (no se muestra): "));
  return signupWithCodi(settings);
}

export async function redeemVoucher(settings: Settings, code: string): Promise<Session> {
  const clean = code.trim().toUpperCase();
  if (!clean) fail("No escribiste un voucher.");
  const redeemed = await new Gateway({ url: settings.url }).redeem(clean);
  await store(settings, redeemed.api_key, "voucher");
  const account = await new Gateway(settings).balance();
  say(green("✓ ") + "Voucher canjeado");
  return { apiKey: redeemed.api_key, account, source: "voucher", fresh: true };
}

export async function useApiKey(settings: Settings, key: string): Promise<Session> {
  const clean = key.trim();
  if (!KEY_PATTERN.test(clean)) fail("Eso no parece una API key de Clabe402 (sk-refill-…).");
  const account = await new Gateway({ url: settings.url, api_key: clean }).balance();
  await store(settings, clean, "api_key");
  say(green("✓ ") + `Sesión de @${account.handle}`);
  return { apiKey: clean, account, source: "api_key", fresh: true };
}

/** The same sign-up as the home page: a new account that opens with a $0.01 CoDi payment (bonus rules apply). */
async function signupWithCodi(settings: Settings): Promise<Session> {
  const phone = (await ask("Tu celular de 10 dígitos para CoDi: ")).replace(/\D/g, "").slice(-10);
  if (phone.length !== 10) fail("El celular debe tener 10 dígitos.");
  const method = await select("¿Cómo quieres pagar?", [
    { value: "push", label: "Notificación en la app de mi banco" },
    { value: "qr", label: "Código QR" },
  ] as const);
  const started = await new Gateway({ url: settings.url }).earlyAccessCodi(method, phone);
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
      fail("Este servidor de Clabe402 todavía no permite vincular desde el navegador. Usa un voucher o tu API key.");
    }
    throw error;
  }
  if (!USER_CODE.test(start.user_code)) fail("El servidor mandó un código de vinculación inválido.");
  // Built here from the configured gateway, not taken from the response, so nothing else can be opened.
  const page = `${settings.url}/vincular#${start.user_code}`;
  say("Abriendo Clabe402 en tu navegador...");
  const opened = openExternal(page);
  say();
  say("Código de vinculación: " + gold(start.user_code));
  if (!opened) say(dim(`Abre ${settings.url}/vincular y escribe el código.`));
  else say(dim(`Si no se abrió, entra a ${settings.url}/vincular y escribe el código.`));
  say();
  const line = ticker();
  const begun = Date.now();
  const deadline = begun + start.expires_in * 1000;
  let interval = Math.max(1, start.interval) * 1000;
  let cancelled = false;
  const onCancel = () => { cancelled = true; };
  process.on("SIGINT", onCancel);
  try {
    for (;;) {
      line.update(gold("◌ ") + `Esperando autorización... ${dim(`(vence en ${mmss(deadline - Date.now())})`)}`);
      const wakeAt = Date.now() + interval;
      while (Date.now() < wakeAt && !cancelled) await new Promise((resolve) => setTimeout(resolve, Math.min(200, interval)));
      if (cancelled) {
        await gateway.deviceCancel(start.device_code).catch(() => undefined);
        line.done("Vinculación cancelada.");
        throw new Exit("Cancelado.", 130);
      }
      try {
        const token = await gateway.deviceToken(start.device_code);
        line.done(green("✓ ") + "Cuenta vinculada");
        await store(settings, token.api_key, "device");
        return { apiKey: token.api_key, account: await new Gateway(settings).balance(), source: "device", fresh: true };
      } catch (error) {
        if (!(error instanceof ApiError)) throw error;
        if (error.code === "authorization_pending") continue;
        if (error.code === "slow_down") { interval += 5_000; continue; }
        line.done("");
        if (error.code === "access_denied") fail("Rechazaste la vinculación en el navegador. No se guardó nada.");
        if (error.code === "expired_token") fail("El código de vinculación venció. Corre el comando otra vez para pedir uno nuevo.");
        if (error.status === 0 && Date.now() < deadline) continue;
        throw error;
      }
    }
  } finally {
    process.off("SIGINT", onCancel);
  }
}
