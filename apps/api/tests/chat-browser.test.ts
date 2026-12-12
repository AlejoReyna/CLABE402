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
const ORIGIN = "https://chat.example";
const types: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff",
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

test("chat: clean start, voucher-only 402 inside the thread, auto-retry after redeem, wallet and threads",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 60_000 }, async (t) => {
    // The fixture upstream is always warm; let this voucher-only flow wake/report it like before.
    const f = await fixture(true, undefined, 1n, {
      trial: { maxInflight: 1, ratePerMinute: 8, maxCompletionTokens: 1024, wakesGpu: true },
    });
    t.after(f.close);
    const shots = process.env.CHAT_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());

    async function open(width: number, height: number, seed?: (now: number) => unknown) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, reducedMotion: "reduce",
        hasTouch: width < 600, isMobile: width < 600 });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error" && !/402|501|fonts\.googleapis|fonts\.gstatic/.test(message.text())) errors.push(message.text()); });
      await page.route(ORIGIN + "/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith("/v1/")) {
          const response = await route.fetch({ url: f.url + url.pathname + url.search });
          return route.fulfill({ response });
        }
        const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
        try {
          const body = await readFile(join(dist, file));
          return route.fulfill({ body, contentType: types[extname(file)] ?? "application/octet-stream" });
        } catch {
          return route.fulfill({ status: 404, body: "" });
        }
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

      // 1. Clean chat: greeting, four task cards, balance pill.
      assert.equal(await page.locator("[data-task]").count(), 4);
      assert.equal(await page.textContent("#balance-pill"), "$0.00");
      await page.waitForSelector("#model-button[data-ready=true]");
      assert.equal(await page.title(), "CLABE402 · Chat");
      assert.ok(await page.isVisible(".home-logo"));
      const pinned = await page.evaluate(() => ({ threads: document.getElementById("app")!.dataset.threads, wallet: document.getElementById("app")!.dataset.wallet }));
      assert.deepEqual(pinned, width >= 1180 ? { threads: "pinned", wallet: "pinned" } : { threads: "closed", wallet: "closed" });
      await shot(page, tag + "-1-chat-limpio");

      // 2. First message with no balance: anonymous account, 402 inside the thread.
      // Preview mode: the card offers no CoDi charging (no amounts/methods/QR) — voucher only.
      await page.fill("#input", "Explícame de forma sencilla, con un ejemplo, qué es la fotosíntesis");
      await page.click("#send");
      await page.waitForSelector(".msg.pay .pay-http-label");
      const payText = await page.textContent(".msg.pay");
      assert.match(payText!, /Se te acabó el saldo/);
      assert.match(payText!, /HTTP 402 · SALDO INSUFICIENTE/);
      assert.doesNotMatch(payText!, /token|llave|URL/i);
      assert.ok(await page.locator(".msg.pay .amounts:not(.amounts-more)").isHidden());
      assert.ok(await page.locator(".msg.pay .methods").isHidden());
      assert.ok(await page.locator(".msg.pay .qr").isHidden());
      assert.ok(await page.locator(".msg.pay .voucher-form input").isVisible());
      await page.locator(".msg.pay").scrollIntoViewIfNeeded();
      await shot(page, tag + "-2-hilo-qr-saldo-agotado");
      const key = await page.evaluate(() => localStorage.getItem("rfl.k"));
      assert.match(key!, /^sk-refill-/);

      // 3. Redeeming a voucher credits the balance → card turns paid → the chat retries the message by itself.
      const voucher = newVoucherCode();
      await f.store.createVouchers({ codes: [voucher.normalized], campaign: "chat-browser", amount: 50_000_000n,
        maxRedemptions: 1, expiresAt: new Date(Date.now() + 86_400_000) });
      await page.fill(".msg.pay .voucher-form input", voucher.display);
      await page.click(".msg.pay .voucher-form button[type=submit]");
      await page.waitForSelector(".pay-card[data-state=paid]", { timeout: 10_000 });
      // Same lines as `clabe402 recargar` in the terminal: voucher credited, GPU ready, and the thread goes on.
      await page.waitForSelector(".msg.pay .steps li[data-key=go]", { timeout: 45_000 });
      assert.match(await page.textContent(".msg.pay .steps") ?? "", /Voucher canjeado.*GPU lista.*Sigo con tu mensaje/s);
      await page.waitForSelector(".msg.assistant .bubble:not(.typing)", { timeout: 10_000 });
      assert.match(await page.textContent(".msg.assistant .bubble") ?? "", /Listo desde el gateway/);
      assert.match(await page.textContent("#balance-pill") ?? "", /^\$(49\.\d\d|50\.00)$/);

      // 3b. An attached image rides as image_url parts and shows as a thumbnail in the thread.
      const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");
      await page.setInputFiles("#image-input", { name: "foto.png", mimeType: "image/png", buffer: png });
      await page.waitForSelector(".attach-thumb img");
      await page.fill("#input", "¿Qué se ve en esta imagen?");
      await page.click("#send");
      await page.waitForFunction(() =>
        [...document.querySelectorAll(".msg.assistant .bubble")].filter((b) => !b.classList.contains("typing") && b.textContent?.trim()).length >= 2);
      assert.ok(await page.locator(".msg.user .msg-images img").count() >= 1);
      assert.match(await page.textContent(".receipt") ?? "", /in \d+ · out \d+ \(\d+ tok\)/);

      // 4. Wallet: balance, messages left, today's spend, actions.
      if (width < 1280) await page.click("#open-wallet-panel");
      await page.waitForSelector(".telemetry-grid");
      // T9: tras la primera respuesta el chat pide un título (una tercera llamada cobrada).
      await page.waitForFunction(() => /Mensajes\s*3/.test(document.getElementById("wallet")?.textContent ?? ""));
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

      // Recarga CoDi y regalar están desactivados de momento; el canje de voucher sigue activo.
      assert.ok(await page.locator(".wallet-actions .btn-platinum").isDisabled());
      assert.ok(await page.locator(".wallet-actions button:has-text('Regalar')").isDisabled());
      assert.ok(await page.locator(".wallet-actions button:has-text('Canjear voucher')").isEnabled());

      // A voucher is refused while the account has balance (one voucher per account, vouchers are to start).
      await page.click(".wallet-actions button:has-text('Voucher')");
      assert.match(await page.textContent("#view-voucher .error") ?? "", /(ya usó un voucher|ya tiene saldo)/);
      await page.click("#modal-close");
      assert.deepEqual(errors, []);
      await close();

      // 5. Thread list (history only in this browser).
      const list = await open(width, height, sampleThreads);
      if (width < 900) await list.page.click("#open-threads");
      await list.page.waitForSelector(".thread-item");
      assert.equal(await list.page.locator(".thread-item").count(), 4);
      assert.match(await list.page.textContent("#threads") ?? "", /solo en este navegador/);
      await list.page.click(".thread-item:first-child .thread-open");
      await list.page.waitForSelector(".msg.assistant ol li");
      if (width < 900) await list.page.click("#open-threads");
      await list.page.waitForTimeout(250);
      await shot(list.page, tag + "-5-lista-de-hilos");
      assert.deepEqual(list.errors, []);
      await list.close();
    }
  });
