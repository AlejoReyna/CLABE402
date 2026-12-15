import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { newVoucherCode } from "../src/domain/voucher.js";
import { chromium } from "playwright";
import type { Page } from "playwright";
import { fixture } from "./fixture.js";

// Drives apps/chat (build it first: pnpm --filter chat build) against the fixture gateway.
// CHAT_SHOTS=dir also saves the screenshots used in the PR.
const dist = fileURLToPath(new URL("../../chat/dist/", import.meta.url));
const uiDist = fileURLToPath(new URL("../../ui/dist/", import.meta.url));
const ORIGIN = "https://chat.example";
const types: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff", ".svg": "image/svg+xml",
};

const sampleThreads = (now: number) => [
  { id: "t1", title: "¿Qué es la fotosíntesis?", updatedAt: now - 5 * 60_000, messages: [
    { id: "a", role: "user", text: "Explícame de forma sencilla, con un ejemplo, qué es la fotosíntesis", at: now - 6 * 60_000 },
    { id: "b", role: "assistant", model: "qwen3.6-35b-a3b", at: now - 5 * 60_000, text:
      "La **fotosíntesis** es la forma en que las plantas hacen su propia comida usando luz.\n\n" +
      "1. Las hojas toman luz del sol.\n2. Las raíces suben agua.\n3. Del aire toman dióxido de carbono.\n\n" +
      "Con eso fabrican azúcar para crecer y sueltan oxígeno. Ejemplo: un frijol en un vaso con algodón crece hacia la ventana porque busca la luz." },
  ] },
  { id: "t2", title: "Correo para pedir prórroga del proyecto", updatedAt: now - 26 * 3_600_000, messages: [
    { id: "c", role: "user", text: "Ayúdame a escribir un mensaje amable para pedir una prórroga del proyecto final", at: now - 26 * 3_600_000 },
    { id: "d", role: "assistant", at: now - 26 * 3_600_000, text: "Claro. Aquí va una propuesta…" },
  ] },
  { id: "t3", title: "Error en mi función de Python", updatedAt: now - 3 * 86_400_000, messages: [
    { id: "e", role: "user", text: "Revisa este código", at: now - 3 * 86_400_000 },
    { id: "f", role: "assistant", at: now - 3 * 86_400_000, text: "```python\nprint('hola')\n```" },
  ] },
  { id: "t4", title: "Traducir carta de presentación", updatedAt: now - 9 * 86_400_000, messages: [
    { id: "g", role: "user", text: "Traduce al inglés", at: now - 9 * 86_400_000 },
    { id: "h", role: "assistant", at: now - 9 * 86_400_000, text: "Dear hiring team…" },
  ] },
];

test("chat: exploration start, activation by voucher without auto-send, wallet and threads",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 120_000 }, async (t) => {
    // The fixture upstream is always warm; let this voucher-only flow wake/report it like before.
    const f = await fixture(true, undefined, 1n, {
      trial: { maxInflight: 1, ratePerMinute: 8, maxCompletionTokens: 1024, wakesGpu: true },
      priorityCampaigns: ["chat-browser-topup"],
    });
    // Shared test DB: lift promo caps and clear voucher IP limits so redemption is deterministic in CI.
    await f.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'voucher:%' OR scope LIKE 'early:%'");
    f.store.promo = {
      ...f.store.promo,
      slotsPerMethod: 0,
      budgetDayMicros: 10n ** 15n,
      budgetTotalMicros: 10n ** 15n,
      earlyAccess: { ...f.store.promo.earlyAccess, daily: 1_000_000 },
      priorityCampaigns: ["chat-browser-topup"],
    };
    t.after(f.close);
    const shots = process.env.CHAT_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());

    async function open(width: number, height: number, seed?: (now: number) => unknown) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion: "reduce",
        hasTouch: width < 600, isMobile: width < 600 });
      // Offline-safe: the page's web fonts come from a CDN; the test never waits on it (system fonts are the fallback).
      await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) => route.fulfill({ status: 200, contentType: "text/css", body: "" }));
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      // One network per viewport. The shared CI database allows two voucher redeems per IP per day,
      // and route.fetch would otherwise send every browser test as the same address.
      const ip = `203.0.113.${1 + Math.floor(Math.random() * 254)}`;
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error" && !/402|501|fonts\.googleapis|fonts\.gstatic/.test(message.text())) errors.push(message.text()); });
      await page.route(ORIGIN + "/**", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.pathname.startsWith("/v1/")) {
          const headers = await request.allHeaders();
          const response = await route.fetch({
            url: f.url + url.pathname + url.search,
            headers: { ...headers, "X-Forwarded-For": ip },
          });
          return route.fulfill({ response });
        }
        const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        // Like production, shared files (the voucher card's /kubo.svg) come from the gateway's UI build.
        for (const root of [dist, uiDist]) {
          try {
            const body = await readFile(join(root, file));
            return route.fulfill({ body, contentType: types[extname(file)] ?? "application/octet-stream" });
          } catch { /* next */ }
        }
        return route.fulfill({ status: 404, body: "" });
      });
      if (seed) await page.addInitScript((threads) => localStorage.setItem("rfl.chat.threads", JSON.stringify(threads)), seed(Date.now()));
      await page.goto(ORIGIN + "/");
      await page.waitForSelector("#home:not([hidden])");
      return { page, errors, close: () => context.close() };
    }
    const shot = async (page: Page, name: string) => {
      if (shots) await page.screenshot({ path: join(shots, name + ".png") });
    };

    for (const [width, height] of [[375, 812], [1280, 800]] as const) {
      const tag = String(width);
      const { page, errors, close } = await open(width, height);

      // 1. Clean chat: dot-matrix welcome stage, greeting, balance pill (no suggested prompt grid).
      assert.equal(await page.locator("[data-task]").count(), 0);
      assert.equal(await page.textContent("#balance-pill"), "$0.00");
      await page.waitForSelector("#model-button[data-ready=true]");
      assert.equal(await page.title(), "CLABE402 · Chat");
      assert.ok(await page.isVisible("#welcome-dots"));
      assert.ok(await page.isVisible("#greeting"));
      const pinned = await page.evaluate(() => ({ threads: document.getElementById("app")!.dataset.threads, wallet: document.getElementById("app")!.dataset.wallet }));
      assert.deepEqual(pinned, width >= 1180 ? { threads: "pinned", wallet: "pinned" } : { threads: "closed", wallet: "closed" });
      await shot(page, tag + "-1-chat-limpio");

      // 2. First message without access: no account is created and nothing reaches the gateway's inference; the
      // activation modal opens and the draft stays in the composer.
      const calls = f.state.calls;
      const draft = "Explícame de forma sencilla, con un ejemplo, qué es la fotosíntesis";
      await page.fill("#input", draft);
      await page.click("#send");
      await page.waitForSelector("#view-access:not([hidden])");
      assert.equal(await page.textContent("#modal-title"), "Activa tu acceso anticipado");
      assert.equal(await page.inputValue("#input"), draft);
      assert.equal(await page.evaluate(() => localStorage.getItem("rfl.k")), null);
      assert.equal(f.state.calls, calls);
      await shot(page, tag + "-2-activa-tu-acceso");

      // 3. Redeeming a voucher there activates the chat in place: toast with the backend's balance, no auto-send.
      const voucher = newVoucherCode();
      // Priority campaign (not trial): avoids promo slots / device trial races on the shared CI database.
      await f.store.createVouchers({ codes: [voucher.normalized], campaign: "chat-browser-topup", amount: 50_000_000n,
        maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000) });
      await page.fill("#access-voucher", voucher.display);
      await page.locator("#view-access form.voucher-form button[type=submit]").click();
      try {
        await page.waitForFunction(
          () => /Acceso activado\. Tienes \$50\.00 MXN disponibles\./.test(document.getElementById("toasts")?.textContent ?? ""),
          undefined,
          { timeout: 20_000 },
        );
      } catch (error) {
        const detail = (await page.locator("#view-access .error").textContent().catch(() => ""))?.trim() ?? "";
        const field = await page.inputValue("#access-voucher").catch(() => "");
        const reason = error instanceof Error ? error.message : String(error);
        throw new Error(`${reason} (field=${JSON.stringify(field)} error=${JSON.stringify(detail)})`);
      }
      await page.waitForSelector("#modal", { state: "hidden" });
      assert.ok(await page.locator("#explore-chip").isHidden());
      assert.equal(await page.inputValue("#input"), draft);
      assert.equal(f.state.calls, calls, "nothing is sent by itself after the redeem");
      assert.match(await page.evaluate(() => localStorage.getItem("rfl.k")) ?? "", /^sk-refill-/);
      await page.click("#send");
      const callsAfterAccess = f.state.calls;
      await page.waitForSelector(".msg.assistant .bubble:not(.typing)", { timeout: 15_000 });
      assert.match(await page.textContent(".msg.assistant .bubble") ?? "", /Listo desde el gateway/);
      assert.match(await page.textContent("#balance-pill") ?? "", /^\$(49\.\d\d|50\.00)$/);
      // T9 fires a second completion for the thread title; trial maxInflight is 1, so wait for it before another send.
      const titleDoneBy = Date.now() + 15_000;
      while (f.state.calls < callsAfterAccess + 2 && Date.now() < titleDoneBy) await page.waitForTimeout(50);
      assert.ok(f.state.calls >= callsAfterAccess + 2, "thread title must finish before a second send under trial maxInflight 1");

      // 3b. An attached image rides as image_url parts and shows as a thumbnail in the thread.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
      await page.setInputFiles("#image-input", { name: "foto.png", mimeType: "image/png", buffer: png });
      await page.waitForSelector(".attach-thumb img");
      await page.fill("#input", "¿Qué se ve en esta imagen?");
      await page.click("#send");
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".msg.assistant .bubble")].filter((b) => !b.classList.contains("typing") && b.textContent?.trim()).length >= 2,
        { timeout: 15_000 });
      assert.ok(await page.locator(".msg.user .msg-images img").count() >= 1);
      assert.match(await page.textContent(".receipt") ?? "", /in \d+ · out \d+ \(\d+ tok\)/);

      // 4. Wallet: balance, messages left, today's spend, actions.
      if (width < 1280) await page.click("#open-wallet-panel");
      await page.waitForSelector(".telemetry-grid");
      // T9: tras la primera respuesta el chat pide un título (una tercera llamada cobrada).
      await page.waitForFunction(() => /Mensajes\s*3/.test(document.getElementById("wallet")?.textContent ?? ""),
        { timeout: 15_000 });
      const wallet = await page.textContent("#wallet");
      assert.match(wallet!, /Saldo disponible/);
      assert.match(wallet!, /Alcance estimado\s*~[\d,]+ msg/);
      assert.match(wallet!, /HOY LLEVAS/);
      assert.match(wallet!, /Mensajes\s*3/);
      assert.match(wallet!, /Recargar \$\d+ con CoDi/);
      for (const label of ["Canjear voucher", "Regalar", "Guardar con mi correo"]) assert.ok(wallet!.includes(label), label);
      await shot(page, tag + "-4-panel-saldo");

      // Email save is a reserved gap: the UI explains it's coming.
      await page.click(".save-callout button");
      await page.fill("#save-email", "persona@example.com");
      await page.click("#view-email button[type=submit]");
      await page.waitForFunction(() => /Muy pronto/.test(document.querySelector("#view-email .status")?.textContent ?? ""));
      await page.click("#modal-close");

      // With a valid access CoDi top-ups, gifting and vouchers are all on.
      assert.ok(await page.locator(".wallet-actions .btn-platinum").isEnabled());
      assert.ok(await page.locator(".wallet-actions button:has-text('Regalar')").isEnabled());
      assert.ok(await page.locator(".wallet-actions button:has-text('Canjear voucher')").isEnabled());

      // Gifting: turn $10 of balance into a voucher code, under the chat's own CSP.
      await page.click(".wallet-actions button:has-text('Regalar')");
      await page.click("#gift-pay-voucher");
      await page.fill("#gift-email", "amigo@example.com");
      await page.getByRole("button", { name: "Emitir voucher · $20" }).waitFor();
      await page.click('#view-gift [data-gift-amount="10"]');
      await page.click("#create-gift");
      await page.getByRole("status").filter({ hasText: "Voucher de $10.00 MXN emitido para amigo@example.com" }).waitFor({ timeout: 15_000 });
      assert.match(await page.locator("#voucher-code").textContent() ?? "", /^CLBE-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      await page.click("#modal-close");

      // The wallet no longer pre-blocks vouchers when the account already has balance; the gateway decides on submit.
      await page.click(".wallet-actions button:has-text('Voucher')");
      assert.equal((await page.textContent("#view-voucher .error"))?.trim() ?? "", "");
      assert.match(await page.textContent("#view-voucher") ?? "", /acredita a tu cuenta actual/);
      assert.ok(await page.locator("#wallet-voucher").isEnabled());
      const topUp = newVoucherCode();
      await f.store.createVouchers({ codes: [topUp.normalized], campaign: "chat-browser-topup", amount: 10_000_000n,
        maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000) });
      await page.fill("#wallet-voucher", topUp.display);
      await page.click("#view-voucher button[type=submit]");
      await page.waitForFunction(
        () => /Voucher canjeado/.test(document.getElementById("toasts")?.textContent ?? ""),
        undefined,
        { timeout: 20_000 },
      );
      await page.keyboard.press("Escape");
      assert.deepEqual(errors, []);
      await close();

      // 5. Thread list (history only in this browser).
      const list = await open(width, height, sampleThreads);
      if (width < 900) await list.page.click("#open-threads");
      await list.page.waitForSelector(".thread-item");
      assert.equal(await list.page.locator(".thread-item").count(), 4);
      assert.match(await list.page.textContent("#threads") ?? "", /se guardan en tu cuenta/);
      await list.page.click(".thread-item:first-child .thread-open");
      await list.page.waitForSelector(".msg.assistant ol li");
      if (width < 900) await list.page.click("#open-threads");
      await list.page.waitForTimeout(250);
      await shot(list.page, tag + "-5-lista-de-hilos");
      assert.deepEqual(list.errors, []);
      await list.close();
    }
  });
