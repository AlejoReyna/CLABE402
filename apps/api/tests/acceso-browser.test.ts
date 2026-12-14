import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { BrowserContext } from "playwright";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

// Drives the early-access home page (apps/ui/acceso.html; build it first: pnpm --filter ui build) against the
// fixture gateway: voucher redeemed inline, $0.01 QR paid by webhook, push request. ACCESO_SHOTS=dir saves screenshots.
const dist = fileURLToPath(new URL("../../ui/dist/", import.meta.url));
const ORIGIN = "https://clabe402.example";
const types: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml",
};

test("acceso anticipado: voucher, QR CoDi de $0.01 pagado y push; las tarjetas pasan a Redimido",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 90_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    // The shared test database keeps rate-limit buckets between runs; start this run with a fresh hourly budget.
    await f.store.pool.query("DELETE FROM rate_limits WHERE scope LIKE 'early:%'");
    await f.store.pool.query("DELETE FROM early_access_slots");
    const shots = process.env.ACCESO_SHOTS;
    if (shots) await mkdir(shots, { recursive: true });
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());
    const errors: string[] = [];

    async function open(width: number, height: number, motion = false): Promise<BrowserContext> {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2,
        reducedMotion: motion ? "no-preference" : "reduce", hasTouch: width < 600, isMobile: width < 600 });
      const ip = `198.19.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
      await context.route(ORIGIN + "/**", async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname.startsWith("/v1/")) {
          const request = route.request();
          const response = await fetch(f.url + url.pathname + url.search, {
            method: request.method(), body: request.postData() ?? undefined,
            headers: { ...await request.allHeaders(), "X-Forwarded-For": ip },
          });
          return route.fulfill({ status: response.status, body: Buffer.from(await response.arrayBuffer()),
            headers: { "Content-Type": response.headers.get("Content-Type") ?? "application/json" } });
        }
        if (url.pathname === "/chat/") return route.fulfill({ status: 200, body: "<h1>chat</h1>", contentType: "text/html" });
        const file = url.pathname === "/acceso" ? "acceso.html" : url.pathname === "/" ? "home.html" : url.pathname.slice(1);
        try {
          return route.fulfill({ status: 200, body: await readFile(join(dist, file)), contentType: types[extname(file)] ?? "application/octet-stream" });
        } catch {
          return route.fulfill({ status: 404, body: "" });
        }
      });
      await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ status: 200, body: "", contentType: "text/css" }));
      context.on("page", (page) => {
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("console", (message) => { if (message.type() === "error" && !/40[49]|503/.test(message.text())) errors.push(message.text()); });
      });
      return context;
    }
    const shot = async (page: import("playwright").Page, name: string) => {
      if (shots) await page.screenshot({ path: join(shots, name + ".png"), fullPage: true });
    };

    for (const [width, height] of [[1280, 820], [375, 812]] as const) {
      // 1. Portada limpia y canje de voucher dentro de la tarjeta.
      const context = await open(width, height);
      const page = await context.newPage();
      await page.goto(ORIGIN + "/acceso");
      await page.locator("#stage-qr #qr-img.qr-dim[src^='data:image/png']").waitFor({ state: "attached" });
      assert.equal(await page.locator("[data-icon]").count(), 0, "no icons or arrows");
      assert.equal(await page.locator("#state-seg").count(), 0, "no preview switcher");
      assert.equal(await page.getByText(/Riel Banxico|Face ID/).count(), 0, "no filler rows");
      if (width >= 640) {
        // Same room for the copy and for the CoDi area in all three cards.
        const boxes = await page.evaluate(() => ["voucher", "qr", "push"].map((m) => {
          const card = document.querySelector(`[data-card="${m}"]`)!;
          const copy = card.querySelector(".card-copy")!.getBoundingClientRect();
          const area = card.querySelector(".codi-stage")!.getBoundingClientRect();
          const button = card.querySelector(".stage-action button")!.getBoundingClientRect();
          return [Math.round(copy.height), Math.round(area.top), Math.round(area.height), Math.round(button.top), Math.round(button.height)];
        }));
        assert.ok(boxes.every((b) => JSON.stringify(b) === JSON.stringify(boxes[0])), JSON.stringify(boxes));
      }
      await shot(page, `${width}-1-inicio`);
      await page.getByRole("button", { name: "Configurar en otra app" }).click();
      assert.equal(await page.locator("#early-access-view").isVisible(), false);
      assert.match(await page.locator("#apps-session-status").innerText(), /Activa tu acceso/);
      assert.ok(await page.getByRole("button", { name: "Copiar API Key" }).isDisabled());
      await page.getByRole("button", { name: "Volver a acceso anticipado" }).click();

      const code = newVoucherCode();
      await f.store.createVouchers({ codes: [code.normalized], campaign: "linkedin-test", amount: 20_000_000n, maxRedemptions: 1,
        expiresAt: new Date(Date.now() + 86_400_000) });
      await page.fill("#inline-voucher-input", code.display.toLowerCase());
      await page.click("#inline-voucher-submit");
      await page.locator('[data-card="voucher"].is-redeemed').waitFor();
      await page.locator('[data-card="push"].is-redeemed').waitFor({ state: width < 640 ? "attached" : "visible" });
      assert.match(await page.locator('[data-card="voucher"] .redeemed-label').innerText(), /Redimido[\s\S]*vence en 2[34] h/);
      await page.waitForTimeout(400);
      await shot(page, `${width}-2-voucher-redimido`);

      // CLI setup uses the actual voucher key, the gateway origin and the live catalog.
      await page.getByRole("button", { name: "Configurar en otra app" }).click();
      const sessionKey = await page.evaluate(() => localStorage.getItem("rfl.k"));
      assert.ok(sessionKey);
      const eye = page.locator("#apps-key-toggle");
      await page.getByRole("button", { name: "Mostrar API Key" }).waitFor();
      const panel = page.getByRole("tabpanel");
      const model = await fetch(f.url + "/v1/models").then(async (response) => (await response.json()).data[0].id as string);
      await page.getByText(`clabe402/${model}`, { exact: false }).waitFor();
      assert.equal((await panel.innerText()).includes(sessionKey), false);
      assert.match(await page.locator("#apps-setup-code").innerText(), /"providers"[\s\S]*"baseURL": "https:\/\/clabe402\.example\/v1"/);
      await eye.click();
      assert.equal((await panel.innerText()).includes(sessionKey), true);
      await page.getByRole("tab", { name: "OpenCode" }).focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await page.getByRole("tab", { name: "Claude Code" }).getAttribute("aria-selected"), "true");
      assert.match(await page.locator("#apps-setup-code").innerText(), /ANTHROPIC_BASE_URL='https:\/\/clabe402\.example'/);
      assert.equal((await panel.innerText()).includes(sessionKey), true);
      await eye.click();
      assert.equal((await panel.innerText()).includes(sessionKey), false);

      const header = await panel.locator(".apps-terminal-bar").boundingBox();
      assert.ok(header);
      if (width < 640) {
        const cdp = await context.newCDPSession(page);
        const y = header.y + header.height / 2;
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 210, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 100, y }] });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await cdp.detach();
      } else {
        await page.getByRole("button", { name: "Siguiente app" }).click();
      }
      assert.equal(await page.getByRole("tab", { name: "Codex" }).getAttribute("aria-selected"), "true");
      assert.match(await page.locator("#apps-setup-code").innerText(), /wire_api = "responses"/);
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await panel.locator('[data-copy="run"]').click();
      await page.getByText("Configuración copiada.", { exact: true }).waitFor();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      assert.ok(copied.includes(sessionKey) && copied.endsWith("codex -p clabe402"), "copies the authenticated launch command");
      assert.equal((await panel.innerText()).includes(sessionKey), false);
      await panel.getByText("Volver a la normalidad").click();
      assert.ok(await panel.getByText("codex", { exact: true }).last().isVisible());

      await page.getByRole("button", { name: "Siguiente app" }).click();
      assert.equal(await page.getByRole("tab", { name: "Grok Build" }).getAttribute("aria-selected"), "true");
      const grokSetup = await page.locator("#apps-setup-code").innerText();
      assert.ok(grokSetup.includes(`model = "${model}"`));
      assert.match(grokSetup, /\[model\.clabe402\][\s\S]*base_url = "https:\/\/clabe402\.example\/v1"[\s\S]*api_backend = "chat_completions"/);
      await eye.click();
      const grokRun = await page.locator("#apps-run-code").innerText();
      assert.ok(grokRun.includes(sessionKey) && grokRun.endsWith("grok --model clabe402"));
      await panel.getByText("Volver a la normalidad").click();
      assert.equal(await page.locator("#apps-reset-code").innerText(), "grok");
      await page.getByRole("button", { name: "Siguiente app" }).click();
      assert.equal(await page.getByRole("tab", { name: "OpenCode" }).getAttribute("aria-selected"), "true");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

      await page.getByRole("button", { name: "Volver a acceso anticipado" }).click();
      assert.equal(await panel.isVisible(), false);
      assert.ok(await page.locator('[data-card="voucher"].is-redeemed').isVisible());
      await context.close();

      // 2. QR CoDi de $0.01: QR real, pago por webhook, bono de $20 y Redimido.
      const qrContext = await open(width, height);
      const qrPage = await qrContext.newPage();
      await qrPage.goto(ORIGIN + "/acceso");
      if (width < 640) await qrPage.click('[data-tab="qr"]');
      await qrPage.fill("#qr-phone", "56" + String(Math.floor(Math.random() * 9e7 + 1e7)));
      await qrPage.click("#qr-start");
      await qrPage.locator("#stage-qr[data-state='waiting'] #qr-img:not(.qr-dim)[src^='data:image/png']").waitFor();
      await qrPage.waitForTimeout(800);
      assert.equal(await qrPage.locator("#method-modal").count(), 0, "no popup");
      await shot(qrPage, `${width}-3-qr`);
      const key = await qrPage.evaluate(() => localStorage.getItem("rfl.k"));
      assert.ok(key);
      const state = await (await fetch(f.url + "/v1/early-access/status", { headers: { Authorization: "Bearer " + key } })).json() as {
        account: { charge: never } };
      assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(state.account.charge)))).status, 200);
      await qrPage.locator('[data-card="qr"].is-redeemed').waitFor();
      assert.match(await qrPage.locator('[data-card="qr"] .redeemed-label').innerText(), /Redimido[\s\S]*Saldo \$20\.01/);
      await qrPage.waitForTimeout(400);
      await shot(qrPage, `${width}-5-qr-redimido`);
      await qrContext.close();

      // 3. Push CoDi: celular y espera.
      const pushContext = await open(width, height);
      const pushPage = await pushContext.newPage();
      await pushPage.goto(ORIGIN + "/acceso");
      if (width < 640) {
        await pushPage.click('[data-tab="push"]');
        await pushPage.waitForTimeout(500);
        assert.equal(await pushPage.locator('[data-tab="push"]').getAttribute("aria-selected"), "true");
        assert.match(await pushPage.locator('[data-tab="push"]').getAttribute("class") ?? "", /text-white/);
        await shot(pushPage, `${width}-0-pills-push`);
      }
      await pushPage.fill("#push-phone", "55" + String(Math.floor(Math.random() * 9e7 + 1e7)));
      await pushPage.click("#push-go");
      await pushPage.locator("[data-card='push'] #stage-push[data-state='waiting']").getByText("Revisa tu celular").waitFor();
      await shot(pushPage, `${width}-6-push-esperando`);
      await pushContext.close();
    }

    // Con un cupo por tarjeta: el voucher y el QR ya se los llevaron otros; esas tarjetas se ven "Redimido" para
    // cualquiera y en celular la pestaña salta a la que sigue libre (push).
    f.store.promo = { ...f.store.promo, slotsPerMethod: 1 };
    for (const [width, height] of [[1280, 820], [375, 812]] as const) {
      const late = await open(width, height);
      const latePage = await late.newPage();
      await latePage.goto(ORIGIN + "/acceso");
      await latePage.locator('[data-card="qr"].is-redeemed').waitFor({ state: "attached" });
      assert.match(await latePage.locator('[data-card="voucher"] .redeemed-label').innerText(), /Redimido[\s\S]*Alguien más/);
      assert.equal(await latePage.locator('[data-card="push"].is-redeemed').count(), 0);
      if (width < 640) assert.equal(await latePage.locator('[data-tab="push"]').getAttribute("aria-selected"), "true");
      await latePage.waitForTimeout(400);
      await shot(latePage, `${width}-7-cupos-tomados`);
      await late.close();
    }
    f.store.promo = { ...f.store.promo, slotsPerMethod: 0 };

    // Logo animado: tres momentos del ciclo de 2 s (Sor Juana, Arco, ajolote).
    const motion = await open(1280, 820, true);
    const page = await motion.newPage();
    await page.goto(ORIGIN + "/acceso");
    for (const [index, wait] of [[0, 600], [1, 2000], [2, 2000]] as const) {
      await page.waitForTimeout(wait);
      if (shots) await page.locator("#brand-logo").screenshot({ path: join(shots, `logo-${index + 1}.png`) });
    }
    await motion.close();
    assert.deepEqual(errors, []);
  });
