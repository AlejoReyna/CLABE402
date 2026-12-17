import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

// "Modo exploración" end to end in Chromium: the home page's "Explorar el chat", the chat open to a visitor with
// INVITE_REQUIRED=1, Gemma 4 as the only model, top-ups shown but off, the activation modal, a voucher redeemed
// in place (no reload, no auto-send) and Gemma answering. A request log proves a visitor never reaches inference,
// GPU status, warmup or private routes. Build first: pnpm --filter ui build && pnpm --filter chat build.
// EXPLORATION_SHOTS=dir saves the PR screenshots.
const chatDist = fileURLToPath(new URL("../../chat/dist/", import.meta.url));
const uiDist = fileURLToPath(new URL("../../ui/dist/", import.meta.url));
const ORIGIN = "https://clabe402.example";
const GEMMA = "gemma-4-26b";
const GEMMA_UPSTREAM = "nvidia/Gemma-4-26B-A4B-NVFP4";
const types: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
};
// What a visitor's browser must never call: inference, GPU (status, warmup), streams, demo accounts, private data.
const forbidden = /^\/v1\/(chat\/|responses|messages|warmup|gpu\/|events|demo\/|models$|account\/|charges|gifts|threads|device\/)/;
const skip = !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER;

type Logged = { method: string; path: string; auth: boolean; body?: string };

async function setup(emailLoginEnabled = false) {
  const f = await fixture(false, undefined, undefined, {
    inviteRequired: true,
    emailLogin: emailLoginEnabled ? { enabled: true, signupsPerIpDaily: 50 } : undefined,
    cliNpxEnabled: true, // as production (CLI_NPX_ENABLED=1)
    extraModels: [{ id: GEMMA, label: "Mini · Gemma 4 26B", upstream: GEMMA_UPSTREAM, inputUsd: "0.20", outputUsd: "0.60",
      maxContext: 65_536, runtime: { hosting: "dedicated", provider: "Google Cloud Run", region: "us-central1" } }],
    chatModels: { visible: [GEMMA], default: GEMMA },
    trial: { maxInflight: 1, ratePerMinute: 50, maxCompletionTokens: 256, wakesGpu: false },
    earlyAccessPerIpDaily: 50,
  });
  // The shared test database keeps limits and grants of earlier runs; this store does not cap them (nothing deleted).
  f.store.promo = { ...f.store.promo, slotsPerMethod: 0, budgetDayMicros: 10n ** 15n, budgetTotalMicros: 10n ** 15n,
    earlyAccess: { ...f.store.promo.earlyAccess, daily: 1_000_000 } };
  await f.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'voucher:%' OR scope LIKE 'early:%' OR scope LIKE 'email-%'");
  const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
  return { f, browser };
}

async function open(browser: Browser, f: Awaited<ReturnType<typeof fixture>>, width: number, height: number,
  options: { roundOver?: boolean } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, reducedMotion: "reduce",
    hasTouch: width < 600, isMobile: width < 600 });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: ORIGIN });
  const log: Logged[] = [];
  const errors: string[] = [];
  const ip = `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
  await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
  await context.route(ORIGIN + "/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith("/v1/")) {
      const headers = await request.allHeaders();
      log.push({ method: request.method(), path: url.pathname, auth: Boolean(headers.authorization), body: request.postData() ?? undefined });
      if (options.roundOver && url.pathname === "/v1/early-access/status") {
        // Every card of the round taken, without touching the shared database's global slots.
        return route.fulfill({ status: 200, contentType: "application/json",
          body: JSON.stringify({ codi_open: false, bonus_mxn: "20.00", slots_taken: { voucher: true, qr: true, push: true }, account: null }) });
      }
      const response = await fetch(f.url + url.pathname + url.search, {
        method: request.method(), body: request.postData() ?? undefined, headers: { ...headers, "X-Forwarded-For": ip },
      });
      return route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()),
        headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" } });
    }
    // Same paths as production: / is the landing, /acceso early access, /chat/ the chat (its build uses base "/",
    // so its assets are looked up in the chat build first).
    const path = url.pathname;
    const candidates = path === "/acceso" ? [uiDist + "acceso.html"] : path === "/" ? [uiDist + "home.html"] : path === "/chat/" ? [chatDist + "index.html"]
      : [chatDist + path.slice(1).replace(/^chat\//, ""), uiDist + path.slice(1)];
    for (const file of candidates) {
      try {
        return await route.fulfill({ status: 200, body: await readFile(file), contentType: types[extname(file)] ?? "application/octet-stream" });
      } catch { /* next */ }
    }
    return route.fulfill({ status: 404, body: "" });
  });
  context.on("page", (page) => {
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error" && !/40[49]|410/.test(message.text())) errors.push(message.text()); });
  });
  const page = await context.newPage();
  return { context, page, log, errors };
}

const visitorCalls = (log: Logged[]) => log.filter((entry) => forbidden.test(entry.path) || entry.auth);
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
async function openPanel(page: Page, name: "wallet" | "threads") {
  const open = await page.evaluate((n) => document.getElementById(n)?.dataset.open === "true", name);
  if (!open) await page.click(name === "wallet" ? "#open-wallet-panel" : "#open-threads");
  await page.waitForFunction((n) => document.getElementById(n)?.dataset.open === "true", name);
}

test("exploración: portada → chat sin cuenta, Gemma 4, recargas restringidas, activación por voucher sin autoenvío",
  { skip, timeout: 120_000 }, async (t) => {
    const { f, browser } = await setup(true);
    t.after(async () => { await browser.close(); await f.close(); });
    const shots = process.env.EXPLORATION_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, name + ".png") }); };
    const { page, log, errors, context } = await open(browser, f, 1440, 900);
    const startCalls = f.state.calls;
    const startProbes = f.state.modelProbes;

    // 1. Home page: "Explorar el chat" beside "Configurar en otra app", and it opens /chat/.
    await page.goto(ORIGIN + "/acceso");
    const explore = page.getByRole("link", { name: "Explorar el chat" });
    await explore.waitFor();
    assert.equal(await explore.getAttribute("href"), "/chat/");
    assert.ok(await page.getByRole("button", { name: "Configurar en otra app" }).isVisible());
    await page.waitForTimeout(300);
    await shot(page, "1-portada-explorar-el-chat");
    await explore.click();
    await page.waitForURL(ORIGIN + "/chat/");

    // 2. The chat opens as is: no voucher, no modal, a quiet "Modo exploración", the visitor copy and $0.00.
    await page.waitForSelector("#model-button[data-ready=true]");
    assert.ok(await page.locator("#modal").isHidden());
    assert.ok(await page.locator("#explore-chip").isVisible());
    assert.equal(await page.textContent("#explore-label"), "Modo exploración");
    assert.equal(await page.textContent("#greeting"), "Explora Clabe402");
    assert.ok(await page.isVisible("#welcome-dots"));
    assert.equal(await page.locator("#home-sub").count(), 0);
    assert.equal(await page.textContent("#balance-pill"), "$0.00");
    assert.equal(await page.getAttribute("#open-wallet", "data-empty"), "false", "no red warning for a visitor");
    assert.ok(await page.locator("#input").isEnabled());
    await shot(page, "2-chat-exploracion");

    // 3. Only Gemma 4, with its real size, and a check mark.
    assert.equal(await page.textContent("#model-name"), "Gemma 4");
    await page.click("#model-button");
    await page.waitForSelector("#model-menu:not([hidden]) .model-option");
    assert.equal(await page.locator(".model-option").count(), 1);
    const option = await page.textContent(".model-option") ?? "";
    assert.match(option, /Gemma 4/);
    assert.match(option, /26B · A4B/);
    assert.doesNotMatch(option, /\bPro\b|\bMini\b|Qwen|visi[oó]n/);
    assert.equal(await page.getAttribute(".model-option", "aria-selected"), "true");
    assert.equal(await page.locator(".model-option .model-option-check svg").count(), 1);
    await shot(page, "3-selector-gemma");
    await page.keyboard.press("Escape");

    // The GPU pill explains the on-demand GPU without asking it anything.
    await page.click("#gpu-pill");
    await page.waitForSelector("#gpu-panel:not([hidden])");
    assert.match(await page.textContent("#gpu-panel") ?? "", /se enciende al recibir un mensaje/);
    await page.keyboard.press("Escape");

    // 4. The $0.00 balance pill is the visible door in: it opens the activation popup that asks for
    //    the code (it used to only open the wallet panel, so a visitor found no popup to enter through).
    await page.click("#open-wallet");
    await page.waitForSelector("#view-access:not([hidden])");
    assert.equal(await page.textContent("#modal-title"), "Activa tu acceso anticipado");
    assert.ok(await page.locator("#access-voucher").isEnabled());
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modal", { state: "hidden" });

    // Wallet: amounts and methods shown but off; the note; a working voucher field.
    await openPanel(page, "wallet");
    await page.waitForSelector("#wallet-explore-voucher");
    assert.equal(await page.locator(".wallet-topup button").count(), 3);
    for (const button of await page.locator(".wallet-topup button, .wallet-methods button").all()) assert.ok(await button.isDisabled());
    assert.equal(await page.locator(".wallet-methods button").count(), 2);
    assert.match(await page.textContent("#wallet") ?? "", /Las recargas están disponibles después de activar tu acceso\./);
    assert.match(await page.textContent("#wallet") ?? "", /Modo exploración/);
    assert.ok(await page.locator("#wallet-explore-voucher").isEnabled());
    assert.equal(await page.locator("#wallet .qr, #wallet img[src^='data:image']").count(), 0, "no QR is generated");
    await shot(page, "4-recargas-restringidas");

    // 5. Enter opens the activation modal; nothing is sent; the draft stays.
    const draft = "Resume en tres puntos qué es CoDi";
    await page.fill("#input", draft);
    await page.press("#input", "Enter");
    await page.waitForSelector("#view-access:not([hidden])");
    assert.equal(await page.textContent("#modal-title"), "Activa tu acceso anticipado");
    const modalText = await page.textContent("#view-access") ?? "";
    assert.match(modalText, /Puedes explorar Clabe402 libremente\. Para enviar mensajes necesitas activar tu acceso\./);
    assert.ok(await page.getByRole("button", { name: "Canjear voucher" }).first().isVisible());
    assert.equal(await page.locator("#view-access a", { hasText: "Ver oportunidades de acceso" }).getAttribute("href"), "/acceso");
    assert.equal(await page.inputValue("#input"), draft);
    assert.equal(await page.locator(".msg").count(), 0, "no fake reply or 402 card in the thread");
    await page.waitForTimeout(400);
    await shot(page, "5-modal-activacion");
    await page.getByRole("button", { name: "Seguir explorando" }).click();
    await page.waitForSelector("#modal", { state: "hidden" });
    assert.equal(await page.inputValue("#input"), draft);

    // The send button does the same.
    await page.click("#send");
    await page.waitForSelector("#view-access:not([hidden])");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modal", { state: "hidden" });

    // A voucher code arriving in the fragment while the chat is already open (no reload, so boot
    // does not run again) opens the same popup prefilled, and the fragment leaves the URL.
    await page.evaluate(() => { location.hash = "RFL-ABCD-EFGH-IJKL"; });
    await page.waitForSelector("#view-access:not([hidden])");
    assert.equal(await page.inputValue("#access-voucher"), "RFL-ABCD-EFGH-IJKL");
    assert.equal(await page.evaluate(() => location.hash), "");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modal", { state: "hidden" });

    // Asking for an email code reveals the 6-digit field, and rebuilding the modal (round load,
    // access refresh, reopening it) no longer erases the typed email or hides that field: the
    // submit used to land on rebuilt nodes and the code step never appeared.
    await page.click("#open-wallet");
    await page.waitForSelector("#view-access:not([hidden])");
    await page.fill("#access-email", "prueba@ejemplo.com");
    await page.click("#access-email-form button[type=submit]");
    await page.waitForSelector("#access-email-code:not([hidden])");
    assert.equal(await page.inputValue("#access-email"), "prueba@ejemplo.com");
    assert.match(await page.textContent("#access-email-form .status") ?? "", /Te mandamos un código a p\*\*\*@ejemplo\.com/);
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modal", { state: "hidden" });
    await page.click("#open-wallet");
    await page.waitForSelector("#view-access:not([hidden])");
    assert.equal(await page.inputValue("#access-email"), "prueba@ejemplo.com", "the typed email survives the rebuild");
    assert.ok(await page.locator("#access-email-code").isVisible(), "the code step survives the rebuild");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modal", { state: "hidden" });

    // 6. The npx commands are readable and copyable without an account.
    await openPanel(page, "threads");
    await page.click("#open-apps");
    await page.waitForSelector("#view-apps:not([hidden]) .npx-list li");
    const apps = await page.textContent("#view-apps") ?? "";
    for (const command of ["npx clabe402", "npx clabe402 codex", "npx clabe402 claude", "npx clabe402 opencode", "npx clabe402 grok"]) {
      assert.ok(apps.includes(command), command);
    }
    await page.click("#view-apps .api-copy >> nth=1");
    await page.waitForFunction(() => /Comando copiado|No pudimos copiar/.test(document.getElementById("toasts")?.textContent ?? ""));
    await page.keyboard.press("Escape");
    await page.waitForSelector("#modal", { state: "hidden" });

    // The draft survives a reload; the visitor is still exploring.
    await page.reload();
    await page.waitForSelector("#model-button[data-ready=true]");
    assert.equal(await page.inputValue("#input"), draft);
    assert.ok(await page.locator("#explore-chip").isVisible());

    // Nothing so far touched inference, a GPU, or an account.
    assert.deepEqual(visitorCalls(log), []);
    assert.equal(f.state.calls, startCalls, "no inference");
    assert.equal(f.state.modelProbes, startProbes, "no upstream probe: no GPU was started");
    // No anonymous account: none of the routes that create one was called (counting rows would race other files).
    assert.equal(log.filter((entry) => /^\/v1\/(demo\/session|vouchers\/redeem|early-access\/codi)/.test(entry.path)).length, 0);
    assert.equal(await page.evaluate(() => localStorage.getItem("rfl.k")), null, "no key was created");

    // 7. A wrong code: a clear message in Spanish, still exploring.
    await page.press("#input", "Enter");
    await page.waitForSelector("#access-voucher");
    await page.fill("#access-voucher", "RFL-0000-0000-0000");
    await page.click("#view-access form.voucher-form:not(.email-login) button[type=submit]");
    await page.waitForFunction(() => /Ese código no existe/.test(document.querySelector("#view-access form.voucher-form:not(.email-login) .error")?.textContent ?? ""));
    assert.ok(await page.locator("#explore-chip").isVisible());

    // 8. A valid voucher activates the chat in place: toast with the backend's balance, draft kept, nothing sent.
    const voucher = newVoucherCode();
    await f.store.createVouchers({ codes: [voucher.normalized], campaign: "exploration-browser", amount: 20_000_000n,
      maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000) });
    await page.fill("#access-voucher", voucher.display.toLowerCase());
    await page.click("#view-access form.voucher-form:not(.email-login) button[type=submit]");
    await page.waitForFunction(() => /Acceso activado\. Tienes \$20\.00 MXN disponibles\./.test(document.getElementById("toasts")?.textContent ?? ""));
    await page.waitForSelector("#modal", { state: "hidden" });
    assert.ok(await page.locator("#explore-chip").isHidden());
    assert.equal(await page.textContent("#balance-pill"), "$20.00");
    assert.equal(await page.inputValue("#input"), draft);
    assert.equal(f.state.calls, startCalls, "no auto-send after the redeem");
    assert.match(await page.textContent("#greeting") ?? "", /¿En qué trabajamos hoy\?/);
    await shot(page, "6-chat-tras-canje");

    // The wallet now offers real top-ups.
    await openPanel(page, "wallet");
    await page.waitForSelector(".wallet-actions .btn-platinum");
    assert.ok(await page.locator(".wallet-actions .btn-platinum").isEnabled());

    // 9. Sending now reaches Gemma itself.
    await page.click("#send");
    await page.waitForSelector(".msg.assistant .bubble:not(.typing)", { timeout: 15_000 });
    assert.match(await page.textContent(".msg.assistant .bubble") ?? "", /Listo desde el gateway/);
    assert.ok(f.state.upstreamModels.includes(GEMMA_UPSTREAM));
    assert.ok(f.state.upstreamModels.every((model) => model === GEMMA_UPSTREAM), JSON.stringify(f.state.upstreamModels));
    const sent = log.find((entry) => entry.path === "/v1/chat/completions");
    assert.equal(JSON.parse(sent!.body!).model, GEMMA);
    // An on-demand model is not polled: no GPU status or warmup calls even with access.
    assert.equal(log.filter((entry) => /^\/v1\/(gpu\/|warmup)/.test(entry.path)).length, 0);

    // 10. A reload keeps the access (the gateway confirms the key).
    await page.reload();
    await page.waitForSelector("#model-button[data-ready=true]");
    await page.waitForFunction(() => document.getElementById("app")?.dataset.access === "active");
    assert.ok(await page.locator("#explore-chip").isHidden());
    assert.deepEqual(errors, []);
    await context.close();
  });

test("exploración en 390, 768, 1440 y 1920: sin desbordes, teclado, sin llamadas privadas; ronda agotada",
  { skip, timeout: 120_000 }, async (t) => {
    const { f, browser } = await setup();
    t.after(async () => { await browser.close(); await f.close(); });
    const shots = process.env.EXPLORATION_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    const probes = f.state.modelProbes;
    const calls = f.state.calls;
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900], [1920, 1080]] as const) {
      const { page, log, errors, context } = await open(browser, f, width, height);
      await page.goto(ORIGIN + "/acceso");
      const explore = page.getByRole("link", { name: "Explorar el chat" });
      await explore.waitFor();
      assert.ok(await explore.isVisible(), width + ": home link visible");
      assert.ok(await noOverflow(page), width + ": home has no horizontal overflow");
      await page.goto(ORIGIN + "/chat/");
      await page.waitForSelector("#model-button[data-ready=true]");
      assert.ok(await noOverflow(page), width + ": chat has no horizontal overflow");
      assert.ok(await page.locator("#explore-chip").isVisible(), width + ": exploration chip");
      assert.ok(await page.locator("#send").isVisible());
      // Focus the composer and type; Enter sends on a keyboard device (on touch, Enter is a new line and the button
      // sends, as before) → the activation modal; Escape closes it.
      await page.focus("#input");
      await page.keyboard.type("Hola");
      if (width < 600) await page.click("#send");
      else await page.keyboard.press("Enter");
      await page.waitForSelector("#view-access:not([hidden])");
      const box = await page.locator(".modal-card").boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1 && box.y >= 0, width + ": modal fits");
      if (width === 390 && shots) { await page.waitForTimeout(400); await page.screenshot({ path: join(shots, "7-movil-modal.png") }); }
      await page.keyboard.press("Escape");
      await page.waitForSelector("#modal", { state: "hidden" });
      assert.equal(await page.inputValue("#input"), "Hola");
      if (width === 390 && shots) await page.screenshot({ path: join(shots, "7-movil.png") });
      assert.deepEqual(visitorCalls(log), [], width + ": no private call");
      assert.deepEqual(errors, [], width + ": console");
      await context.close();
    }

    // Every card of the round taken: the home link stays, the chat says so, no waitlist.
    const { page, log, errors, context } = await open(browser, f, 1440, 900, { roundOver: true });
    await page.goto(ORIGIN + "/acceso");
    await page.getByRole("link", { name: "Explorar el chat" }).waitFor();
    await page.locator('[data-card="push"].is-redeemed').waitFor({ state: "attached" });
    assert.ok(await page.getByRole("link", { name: "Explorar el chat" }).isVisible());
    await page.goto(ORIGIN + "/chat/");
    await page.waitForSelector("#home-round:not([hidden])");
    assert.equal(await page.textContent("#home-round"), "Los accesos de esta ronda ya fueron redimidos. Puedes seguir explorando Clabe402.");
    await page.fill("#input", "Hola");
    await page.press("#input", "Enter");
    await page.waitForSelector("#view-access:not([hidden])");
    assert.match(await page.textContent("#view-access") ?? "", /Los accesos de esta ronda ya fueron redimidos/);
    assert.equal(await page.locator("#view-access a", { hasText: "Ver oportunidades de acceso" }).count(), 0);
    assert.equal(await page.locator("#view-access input[type=email]").count(), 0, "no waitlist");
    await page.waitForTimeout(400);
    if (shots) await page.screenshot({ path: join(shots, "8-ronda-agotada.png") });
    assert.deepEqual(visitorCalls(log), []);
    assert.deepEqual(errors, []);
    await context.close();
    assert.equal(f.state.modelProbes, probes);
    assert.equal(f.state.calls, calls);
  });
