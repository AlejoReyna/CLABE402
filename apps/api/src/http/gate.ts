import type { MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { apiError } from "../application/chat.js";

export const gateCookie = "c402";
// The early-access routes are how a guest gets in from the home page, like redeeming a voucher.
const openPaths = new Set(["/health", "/webhooks/pey", "/v1/vouchers/redeem", "/robots.txt",
  "/v1/early-access/status", "/v1/early-access/codi",
  // Sign-up and sign-in by email: the person has no key yet. Rate limited; the code only opens the platform.
  "/v1/auth/email/request-code", "/v1/auth/email/verify-code",
  // Terminal linking: the terminal has no key yet. Rate limited, and it only works once someone approves it.
  "/v1/device/authorize", "/v1/device/token", "/v1/device/cancel",
  // Read-only settings the public pages render with (npx commands, the chat's model list). They come from this
  // gateway's configuration and catalog: no account, no balance, and no upstream or GPU is asked.
  "/v1/public/config", "/v1/public/chat-models"]);
const CACHE_MS = 30_000;
// The chat page and its files are public too: a visitor explores it in "modo exploración". It holds no key; sending
// a message, topping up or reading an account still needs a valid key on /v1/*.
const publicPages = /^\/(?:$|acceso$|vincular$|assets\/|kubo\.svg$|logo\.png$|favicon\.png$|chat\/?$|chat\/assets\/|chat\/logo\.png$|chat\/privacidad\.html$|chat\/artifact\.html$)/;

/**
 * Hides the whole site behind a redeemed voucher. A request passes with a valid API key, sent either as the
 * HttpOnly cookie that voucher redemption sets (pages and the web UI) or as a Bearer header on /v1/* (CLI).
 * Keys are checked against the database, so revoking a key closes access. Payment webhooks, the health check
 * and the redeem route stay open: Pey and Lightsail need them, and redeeming is how a guest gets in.
 */
export function inviteGate(authenticate: (key: string) => Promise<string | undefined>,
  options: { emailLogin?: boolean } = {}): MiddlewareHandler {
  const page = gatePage(Boolean(options.emailLogin));
  const valid = new Map<string, number>();
  async function check(key: string | undefined) {
    if (!key || !/^sk-refill-[\w-]{43}$/.test(key)) return false;
    const until = valid.get(key);
    if (until && until > Date.now()) return true;
    if (!await authenticate(key)) { valid.delete(key); return false; }
    if (valid.size > 1000) valid.clear();
    valid.set(key, Date.now() + CACHE_MS);
    return true;
  }
  return async (c, next) => {
    c.header("X-Robots-Tag", "noindex, nofollow");
    const path = c.req.path;
    // The Admin Console (/admin/ pages and /v1/admin/*) skips the voucher gate: its API checks ADMIN_API_KEY itself.
    // The jury view (/auditoria and /v1/audit/*) also checks its own link-based session.
    if (openPaths.has(path) || path.startsWith("/v1/admin/") || path === "/admin" || path.startsWith("/admin/")
      || path.startsWith("/v1/audit/") || path === "/auditoria" || path.startsWith("/auditoria/")
      || c.req.method === "OPTIONS") return next();
    // The home page, the chat page and their static files are public so anyone can see them. Everything else under
    // /v1/ (warmup, models, demo sessions, chat, charges) stays behind the voucher, so a visitor spends nothing.
    if ((c.req.method === "GET" || c.req.method === "HEAD") && publicPages.test(path)) return next();
    if (path.startsWith("/v1/")) {
      const bearer = /^Bearer (\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];
      if (await check(bearer) || await check(getCookie(c, gateCookie))) return next();
      return apiError(401, "invite_required", "Necesitas un voucher de invitado para entrar.");
    }
    if (await check(getCookie(c, gateCookie))) return next();
    if (c.req.method !== "GET") return apiError(401, "invite_required", "Necesitas un voucher de invitado para entrar.");
    c.header("Cache-Control", "no-store");
    return c.html(page, 401);
  };
}

export const robotsTxt = "User-agent: *\nDisallow: /\n";

// The web UI (apps/ui/src/main.ts) and the chat (apps/chat/src/api.ts) keep their API key in localStorage under
// these names, so a redeemed voucher becomes the account both open with.
const gatePage = (emailLogin: boolean) => `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Clabe402</title>
<style>
  :root{color-scheme:dark}
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b0d10;color:#e8ebef;font:16px/1.5 system-ui,sans-serif}
  main{width:min(92vw,380px)}
  h1{font-size:1.6rem;margin:0 0 .25rem}
  p{color:#9aa4b2;margin:.25rem 0 1.25rem}
  input,button{width:100%;box-sizing:border-box;padding:.8rem 1rem;border-radius:10px;font:inherit}
  input{background:#14181d;border:1px solid #2a313a;color:inherit;letter-spacing:.04em}
  button{margin-top:.75rem;border:0;background:#e8b84a;color:#17120a;font-weight:600;cursor:pointer}
  button:disabled{opacity:.6;cursor:wait}
  #msg,#emsg{min-height:1.4em;margin-top:.75rem;color:#ff8f8f;font-size:.9rem}
  #emsg.ok{color:#9ad7a8}
  .or{margin:1.5rem 0 .75rem;color:#6e7782;font-size:.85rem;text-align:center}
  #ecode{margin-top:.75rem}
</style></head>
<body><main>
  <h1>Clabe402</h1>
  <p>${emailLogin ? "Entra con tu correo, un voucher de invitado o la clave de tu cuenta." : "Acceso solo con voucher de invitado o con la clave de tu cuenta."}</p>
  ${emailLogin ? `<form id="ef" autocomplete="on" novalidate>
    <input id="email" type="email" placeholder="tu@correo.com" maxlength="254" autocomplete="email" required>
    <input id="ecode" type="text" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="Código de 6 dígitos" autocomplete="one-time-code" hidden>
    <button id="ego">Enviarme un código</button>
    <div id="emsg" role="status"></div>
  </form>
  <p class="or">o con un voucher</p>` : ""}
  <form id="f" autocomplete="off">
    <input id="code" type="password" placeholder="RFL-XXXX-XXXX-XXXX o sk-refill-…" maxlength="80" spellcheck="false" autocomplete="current-password" autofocus required>
    <button id="go">Entrar</button>
    <div id="msg" role="alert"></div>
  </form>
</main>
<script>
  function saveKey(apiKey, fromVoucher) {
    try {
      localStorage.setItem("refillmx-key", apiKey);
      localStorage.setItem("rfl.k", apiKey);
      if (fromVoucher) localStorage.setItem("rfl.voucher", apiKey.slice(-12));
      else localStorage.removeItem("rfl.voucher");
    } catch {}
  }
  const ef = document.getElementById("ef");
  if (ef) {
    const email = document.getElementById("email"), ecode = document.getElementById("ecode"),
      emsg = document.getElementById("emsg"), ego = document.getElementById("ego");
    let step = "email";
    ef.addEventListener("submit", async (event) => {
      event.preventDefault();
      ego.disabled = true; emsg.textContent = ""; emsg.className = "";
      try {
        if (step === "email") {
          const response = await fetch("/v1/auth/email/request-code", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: email.value.trim() }),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.error?.message ?? "No se pudo enviar el código.");
          step = "code"; email.readOnly = true; ecode.hidden = false; ecode.focus();
          ego.textContent = "Entrar";
          emsg.className = "ok"; emsg.textContent = "Te mandamos un código a " + body.email_masked + ". Vence en 10 minutos.";
        } else {
          const response = await fetch("/v1/auth/email/verify-code", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: email.value.trim(), code: ecode.value.trim() }),
          });
          const body = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(body.error?.message ?? "Código inválido.");
          saveKey(body.api_key, false);
          location.replace(location.pathname + location.search);
        }
      } catch (error) {
        emsg.textContent = error.message;
      } finally {
        ego.disabled = false;
      }
    });
  }
  const code = document.getElementById("code"), msg = document.getElementById("msg"), go = document.getElementById("go");
  const hash = decodeURIComponent(location.hash.slice(1));
  if (/^[A-Za-z0-9-]{8,40}$/.test(hash)) code.value = hash;
  document.getElementById("f").addEventListener("submit", async (event) => {
    event.preventDefault();
    go.disabled = true; msg.textContent = "";
    try {
      const value = code.value.trim();
      let apiKey;
      if (/^sk-refill-/.test(value)) {
        const response = await fetch("/v1/gate/session", { method: "POST", headers: { Authorization: "Bearer " + value } });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error?.message ?? "Esa clave no es válida.");
        apiKey = value;
      } else {
        const response = await fetch("/v1/vouchers/redeem", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: value }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.error?.message ?? "No se pudo canjear el código.");
        apiKey = body.api_key;
      }
      saveKey(apiKey, !/^sk-refill-/.test(value));
      location.replace(location.pathname + location.search);
    } catch (error) {
      msg.textContent = error.message;
      go.disabled = false;
    }
  });
</script></body></html>`;
