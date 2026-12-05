import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium } from "playwright";
import { accountSchema, sessionSchema } from "@refillmx/shared";
import { fixture } from "./fixture.js";

test("V-10/V-14 browser 402, QR, paid, automatic retry, responsive layout and SSE reconnect",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 25_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1280, height: 940 } });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      const line = message.text();
      if (message.type() === "error" && !/status of (402|503)\b/.test(line)) errors.push(line);
    });
    let attempts = 0;
    await page.route("**/v1/events", async (route) => {
      attempts++;
      if (attempts === 1) return route.fulfill({ status: 503, body: "temporary network interruption" });
      return route.continue();
    });
    const render = await page.goto(f.url);
    assert.equal(render?.status(), 200);
    await page.getByRole("heading", { name: "Que no se corte el hilo." }).waitFor();
    const session = page.waitForResponse((response) => response.url().endsWith("/v1/demo/session"));
    await page.getByRole("button", { name: "Iniciar demo" }).click();
    const { api_key: key } = sessionSchema.parse(await (await session).json());
    await page.getByText("En vivo", { exact: true }).waitFor();
    assert.ok(attempts >= 2);
    await page.getByRole("button", { name: "Ejecutar solicitud" }).click();
    await page.getByText("Solicitud en pausa", { exact: true }).waitFor();
    await page.getByRole("img", { name: "Código QR CoDi para escanear" }).waitFor();
    const pending = accountSchema.parse(await (await fetch(f.url + "/v1/account/balance", {
      headers: { Authorization: "Bearer " + key },
    })).json()).pending_charge!;
    const upstreamLatch = Promise.withResolvers<void>();
    f.state.gate = upstreamLatch.promise;
    t.after(() => upstreamLatch.resolve());
    const payment = await f.makeCharge(pending);
    assert.equal((await f.postWebhook(JSON.stringify(payment))).status, 200);
    await page.getByText("Pago confirmado", { exact: true }).waitFor();
    assert.match(await page.locator("#balance").innerText(), /20.00/);
    upstreamLatch.resolve();
    await page.getByText("Listo desde el gateway.", { exact: true }).waitFor();
    await page.getByText("Solicitud completada", { exact: true }).waitFor();
    assert.equal(f.state.calls, 1);
    if (process.env.TEST_SCREENSHOT) await page.screenshot({ path: process.env.TEST_SCREENSHOT, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  });
