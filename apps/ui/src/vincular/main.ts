import "../acceso/acceso.css";
import "./vincular.css";

/**
 * /vincular: approve or reject a terminal that runs `clabe402 login`. The code comes in the URL fragment
 * (never sent to the server by the browser) and is only checked after a click; approving needs another click.
 * Without a saved session, a modal collects email OTP registration before lookup or approve can continue.
 */

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("link-form");
const codeInput = $<HTMLInputElement>("link-code");
const review = $("link-review");
const status = $("link-status");
const approve = $<HTMLButtonElement>("link-approve");
const deny = $<HTMLButtonElement>("link-deny");
const check = $<HTMLButtonElement>("link-check");
const registerModal = $("link-register-modal");
const registerForm = $<HTMLFormElement>("link-register-form");
const registerEmail = $<HTMLInputElement>("link-register-email");
const registerCodeWrap = $("link-register-code-wrap");
const registerCode = $<HTMLInputElement>("link-register-code");
const registerSubmit = $<HTMLButtonElement>("link-register-submit");
const registerHint = $("link-register-hint");
let reviewed: string | undefined;
let busy = false;
let emailStep: "email" | "code" = "email";
let registerDone: ((ok: boolean) => void) | undefined;

/** Same rule as the gateway: 8 consonants, shown as XXXX-XXXX. */
export function normalizeCode(value: string) {
  const letters = value.toUpperCase().replace(/[^A-Z]/g, "");
  return /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(letters) ? letters.slice(0, 4) + "-" + letters.slice(4) : undefined;
}

function storedKey() {
  try { return localStorage.getItem("rfl.k") ?? localStorage.getItem("refillmx-key") ?? undefined; }
  catch { return undefined; }
}

function saveKey(key: string) {
  try {
    localStorage.setItem("rfl.k", key);
    localStorage.setItem("refillmx-key", key);
  } catch { /* private mode */ }
}

function say(message: string, tone: "ok" | "error" | "" = "") {
  status.textContent = message;
  if (tone) status.dataset.tone = tone;
  else delete status.dataset.tone;
}

function registerHintText(message: string, tone: "" | "err" | "ok" = "") {
  registerHint.textContent = message;
  if (tone) registerHint.dataset.tone = tone;
  else delete registerHint.dataset.tone;
}

function resetRegisterForm() {
  emailStep = "email";
  registerEmail.readOnly = false;
  registerEmail.value = "";
  registerCode.value = "";
  registerCodeWrap.hidden = true;
  registerCode.hidden = true;
  registerSubmit.textContent = "Enviarme un código";
  registerSubmit.disabled = false;
  registerHintText("");
}

function closeRegisterModal(ok: boolean) {
  registerModal.hidden = true;
  const done = registerDone;
  registerDone = undefined;
  if (!ok) resetRegisterForm();
  done?.(ok);
}

function openRegisterModal() {
  resetRegisterForm();
  registerModal.hidden = false;
  registerEmail.focus();
}

function ensureBrowserAccount(): Promise<boolean> {
  if (storedKey()) return Promise.resolve(true);
  openRegisterModal();
  return new Promise((resolve) => { registerDone = resolve; });
}

function setBusy(value: boolean) {
  busy = value;
  approve.disabled = deny.disabled = check.disabled = value;
}

async function call(path: string, code: string) {
  const key = storedKey();
  if (!key) {
    if (!(await ensureBrowserAccount())) return undefined;
    return call(path, code);
  }
  const response = await fetch(path, {
    method: "POST", credentials: "omit", cache: "no-store",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ user_code: code }),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown> & { error?: { code?: string; message?: string } };
  if (response.status === 401) {
    try { localStorage.removeItem("rfl.k"); localStorage.removeItem("refillmx-key"); } catch { /* */ }
    say("Tu sesión venció. Vuelve a registrarte con tu correo.", "error");
    if (!(await ensureBrowserAccount())) return undefined;
    return call(path, code);
  }
  if (!response.ok) {
    review.hidden = true;
    reviewed = undefined;
    const message = response.status === 429 ? "Hiciste muchos intentos. Espera un minuto y vuelve a intentarlo."
      : body.error?.message ?? "No pudimos revisar el código. Intenta de nuevo.";
    say(message, "error");
    return undefined;
  }
  return body;
}

async function lookup() {
  const code = normalizeCode(codeInput.value);
  if (!code) {
    say("Escribe las 8 letras que ves en tu terminal.", "error");
    codeInput.focus();
    return;
  }
  if (!(await ensureBrowserAccount())) {
    say("Necesitas una cuenta para aprobar la vinculación.");
    return;
  }
  codeInput.value = code;
  setBusy(true);
  say("Revisando…");
  try {
    const found = await call("/v1/device/lookup", code);
    if (!found) return;
    const key = storedKey();
    const account = await fetch("/v1/account/balance", { headers: { Authorization: "Bearer " + key }, credentials: "omit" })
      .then((r) => r.ok ? r.json() as Promise<{ handle?: string; balance_mxn?: string }> : {}).catch(() => ({}));
    $("link-handle").textContent = "handle" in account && account.handle ? "@" + account.handle : "de Clabe402";
    $("link-balance").textContent = "balance_mxn" in account && account.balance_mxn ? "$" + Number(account.balance_mxn).toFixed(2) + " MXN" : "tu cuenta";
    const expires = new Date(String(found.expires_at));
    $("link-expiry").textContent = `El código ${code} vence a las ${expires.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}.`;
    reviewed = code;
    review.hidden = false;
    say("");
    approve.focus();
  } catch {
    say("No pudimos conectar con Clabe402. Revisa tu conexión.", "error");
  } finally {
    setBusy(false);
  }
}

async function decide(ok: boolean) {
  if (!reviewed || busy) return;
  setBusy(true);
  try {
    const result = await call(ok ? "/v1/device/approve" : "/v1/device/deny", reviewed);
    if (!result) return;
    review.hidden = true;
    form.hidden = true;
    say(ok ? "✓ Terminal vinculada. Ya puedes volver a tu terminal." : "Rechazaste la vinculación. La terminal no recibió acceso.", ok ? "ok" : "");
    $("link-title").focus();
  } catch {
    say("No pudimos conectar con Clabe402. Revisa tu conexión.", "error");
  } finally {
    setBusy(false);
  }
}

registerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (registerSubmit.disabled) return;
  const email = registerEmail.value.trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    registerHintText("Escribe un correo válido.", "err");
    return registerEmail.focus();
  }
  if (emailStep === "code" && !/^\d{6}$/.test(registerCode.value.trim())) {
    registerHintText("Escribe el código de 6 dígitos que llegó a tu correo.", "err");
    return registerCode.focus();
  }
  registerSubmit.disabled = true;
  try {
    if (emailStep === "email") {
      const res = await fetch("/v1/auth/email/request-code", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }), credentials: "omit",
      });
      const data = (await res.json().catch(() => ({}))) as {
        email_masked?: string; expires_in_minutes?: number; error?: { message?: string };
      };
      if (!res.ok) throw new Error(data.error?.message ?? "No pudimos enviar el código.");
      emailStep = "code";
      registerEmail.readOnly = true;
      registerCodeWrap.hidden = false;
      registerCode.hidden = false;
      registerSubmit.textContent = "Crear cuenta y continuar";
      registerHintText(`Te mandamos un código a ${data.email_masked}. Vence en ${data.expires_in_minutes ?? 10} minutos.`);
      registerCode.focus();
      return;
    }
    const res = await fetch("/v1/auth/email/verify-code", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, code: registerCode.value.trim() }), credentials: "omit",
    });
    const data = (await res.json().catch(() => ({}))) as { api_key?: string; error?: { message?: string } };
    if (!res.ok || !data.api_key) throw new Error(data.error?.message ?? "El código no es válido o ya venció.");
    saveKey(data.api_key);
    registerHintText("Cuenta lista. Continuando…", "ok");
    closeRegisterModal(true);
  } catch (error) {
    registerHintText(error instanceof Error ? error.message : "No pudimos verificar el correo.", "err");
  } finally {
    registerSubmit.disabled = false;
  }
});

document.querySelectorAll("[data-register-close]").forEach((el) => {
  el.addEventListener("click", () => closeRegisterModal(false));
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !registerModal.hidden) closeRegisterModal(false);
});

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void lookup();
});
codeInput.addEventListener("input", () => {
  if (reviewed && normalizeCode(codeInput.value) !== reviewed) {
    reviewed = undefined;
    review.hidden = true;
  }
});
approve.addEventListener("click", () => void decide(true));
deny.addEventListener("click", () => void decide(false));

const fromLink = normalizeCode(decodeURIComponent(location.hash.slice(1)));
if (fromLink) codeInput.value = fromLink;
if (location.hash) history.replaceState(null, "", location.pathname);