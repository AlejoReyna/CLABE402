import "../acceso/acceso.css";
import "./vincular.css";

/**
 * /vincular: approve or reject a terminal that runs `clabe402 login`. The code comes in the URL fragment
 * (never sent to the server by the browser) and is only checked after a click; approving needs another click.
 * The approval travels with this browser's key as a Bearer header, so another site cannot forge it.
 */

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const form = $<HTMLFormElement>("link-form");
const codeInput = $<HTMLInputElement>("link-code");
const keyInput = $<HTMLInputElement>("link-key");
const review = $("link-review");
const login = $("link-login");
const status = $("link-status");
const approve = $<HTMLButtonElement>("link-approve");
const deny = $<HTMLButtonElement>("link-deny");
const check = $<HTMLButtonElement>("link-check");
let reviewed: string | undefined;
let busy = false;

/** Same rule as the gateway: 8 consonants, shown as XXXX-XXXX. */
export function normalizeCode(value: string) {
  const letters = value.toUpperCase().replace(/[^A-Z]/g, "");
  return /^[BCDFGHJKLMNPQRSTVWXZ]{8}$/.test(letters) ? letters.slice(0, 4) + "-" + letters.slice(4) : undefined;
}

function storedKey() {
  try { return localStorage.getItem("rfl.k") ?? localStorage.getItem("refillmx-key") ?? undefined; }
  catch { return undefined; }
}
const currentKey = () => keyInput.value.trim() || storedKey();

function say(message: string, tone: "ok" | "error" | "" = "") {
  status.textContent = message;
  if (tone) status.dataset.tone = tone;
  else delete status.dataset.tone;
}

function setBusy(value: boolean) {
  busy = value;
  approve.disabled = deny.disabled = check.disabled = value;
}

async function call(path: string, code: string) {
  const key = currentKey();
  if (!key) {
    login.hidden = false;
    say("Activa tu acceso en este navegador o usa tu API key para continuar.");
    return undefined;
  }
  const response = await fetch(path, {
    method: "POST", credentials: "omit", cache: "no-store",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ user_code: code }),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown> & { error?: { code?: string; message?: string } };
  if (response.status === 401) {
    login.hidden = false;
    say("Tu acceso en este navegador ya no es válido. Actívalo de nuevo o usa tu API key.", "error");
    return undefined;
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
  codeInput.value = code;
  setBusy(true);
  say("Revisando…");
  try {
    const found = await call("/v1/device/lookup", code);
    if (!found) return;
    const account = await fetch("/v1/account/balance", { headers: { Authorization: "Bearer " + currentKey() }, credentials: "omit" })
      .then((r) => r.ok ? r.json() as Promise<{ handle?: string; balance_mxn?: string }> : {}).catch(() => ({}));
    $("link-handle").textContent = "handle" in account && account.handle ? "@" + account.handle : "de Clabe402";
    $("link-balance").textContent = "balance_mxn" in account && account.balance_mxn ? "$" + Number(account.balance_mxn).toFixed(2) + " MXN" : "tu cuenta";
    const expires = new Date(String(found.expires_at));
    $("link-expiry").textContent = `El código ${code} vence a las ${expires.toLocaleTimeString("es-MX", { hour: "2-digit", minute: "2-digit" })}.`;
    reviewed = code;
    review.hidden = false;
    login.hidden = true;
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
    keyInput.value = "";
    say(ok ? "✓ Terminal vinculada. Ya puedes volver a tu terminal." : "Rechazaste la vinculación. La terminal no recibió acceso.", ok ? "ok" : "");
    $("link-title").focus();
  } catch {
    say("No pudimos conectar con Clabe402. Revisa tu conexión.", "error");
  } finally {
    setBusy(false);
  }
}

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

// The code arrives as /vincular#XXXX-XXXX. Fill it in, then drop the fragment; nothing is sent until a click.
const fromLink = normalizeCode(decodeURIComponent(location.hash.slice(1)));
if (fromLink) codeInput.value = fromLink;
if (location.hash) history.replaceState(null, "", location.pathname);
if (!storedKey()) login.hidden = false;
