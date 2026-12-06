import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chargeSchema } from "@refillmx/shared";
import { chromium } from "playwright";
import { fixture } from "./fixture.js";

test("Kubo shares a README badge and sends gifts at 396×560 under Tauri CSP",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 25_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const sender = await f.session();
    const recipient = await f.session();
    await f.seed(sender.id, 50_000_000n);
    const { app: { security: { csp } } } = JSON.parse(await readFile(
      new URL("../../desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8",
    ));
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 396, height: 560 }, reducedMotion: "reduce" });
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(({ origin, key }) => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} });
      Object.defineProperty(navigator, "clipboard", { value: undefined });
      localStorage.setItem("refillmx-origin", origin);
      localStorage.setItem("refillmx-key", key);
      document.addEventListener("securitypolicyviolation", (event) => {
        document.documentElement.dataset.cspViolation = event.violatedDirective;
      });
    }, { origin: f.url, key: sender.key });
    await page.route(f.url + "/", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "Content-Security-Policy": csp } });
    });

    const measure = async (state: string) => {
      const layout = await page.evaluate(() => {
        const elements = [document.documentElement, document.querySelector<HTMLElement>(".view-stage")!];
        return {
          viewport: [innerWidth, innerHeight],
          overflow: elements.map((element) => ({
            x: element.scrollWidth - element.clientWidth,
            y: element.scrollHeight - element.clientHeight,
          })),
          inlineStyles: document.querySelectorAll("[style]").length,
          violation: document.documentElement.dataset.cspViolation,
        };
      });
      assert.deepEqual(layout.viewport, [396, 560], state);
      assert.ok(layout.overflow.every(({ x, y }) => x <= 0 && y <= 0), state + " " + JSON.stringify(layout.overflow));
      assert.equal(layout.inlineStyles, 0, state);
      assert.equal(layout.violation, undefined, state);
    };
    await page.goto(f.url);
    await page.locator('#live[data-online="true"]').waitFor();
    await measure("Companion");
    const openBadge = page.getByRole("button", { name: "Badge README" });
    await openBadge.click();
    const badgeDialog = page.getByRole("dialog", { name: "Badge para tu README de GitHub" });
    const badge = badgeDialog.getByRole("img", { name: "Fund my tokens en RefillMX" });
    await page.waitForFunction(() =>
      (document.querySelector<HTMLImageElement>("#fund-badge-preview")?.naturalWidth ?? 0) > 0);
    assert.match((await badge.getAttribute("src"))!, /^data:image\/svg\+xml;charset=utf-8,/);
    await badgeDialog.getByRole("button", { name: "Copiar Markdown" }).click();
    const markdown = badgeDialog.getByRole("textbox", { name: "Markdown para el README de GitHub" });
    const badgeUrl = f.url + "/badge/" + sender.handle + ".svg";
    const publicLink = f.url + "/fund/@" + sender.handle;
    assert.equal(await markdown.inputValue(), `[![Fund my tokens en RefillMX](${badgeUrl})](${publicLink})`);
    assert.ok(await markdown.evaluate((input: HTMLInputElement) =>
      input.readOnly && document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length));
    assert.ok(await badgeDialog.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight));
    await measure("Badge README");
    await badgeDialog.getByRole("button", { name: "Cerrar" }).click();
    await badgeDialog.waitFor({ state: "hidden" });
    assert.ok(await openBadge.evaluate((button) => document.activeElement === button));
    await page.getByRole("tab", { name: "Recargar" }).click();
    await page.getByRole("button", { name: "Regalar", exact: true }).click();

    const balance = page.getByRole("button", { name: "Con mi saldo" });
    const qr = page.getByRole("button", { name: "Con CoDi QR" });
    const email = page.locator("#gift-email");
    const handle = page.locator("#gift-recipient");
    assert.equal(await balance.getAttribute("aria-pressed"), "true");
    await measure("Formulario de saldo");
    await page.getByRole("button", { name: "Enviar regalo · $20" }).click();
    await page.getByText("Escribe un correo válido.").waitFor();
    await measure("Correo obligatorio");
    await email.fill("destinatario@example.com");
    await handle.fill("@" + recipient.handle);
    await page.locator("#gift-note-input").fill("a".repeat(100));
    await page.getByRole("button", { name: "Enviar regalo · $20" }).click();
    await page.getByText("Regalo enviado", { exact: true }).waitFor();
    await page.getByText("No se pudo despachar el certificado por correo.").waitFor();
    await page.waitForFunction(() => document.querySelector("#balance")?.textContent?.includes("30.00"));
    assert.equal((await recipient.snapshot()).balance_mxn, "20.000000");
    await measure("Confirmación de saldo");

    await page.getByRole("button", { name: "Regalar de nuevo" }).click();
    await page.getByRole("button", { name: "$50", exact: true }).click();
    assert.ok(await balance.isDisabled());
    assert.equal(await qr.getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "$10", exact: true }).click();
    assert.equal(await balance.getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "$20", exact: true }).click();
    // Spend from a second client so the browser submits against an out-of-date balance.
    const otherGift = await fetch(f.url + "/v1/gifts", {
      method: "POST",
      headers: { ...sender.headers, "Content-Type": "application/json" },
      body: JSON.stringify({ recipient_email: "otro@example.com", amount_mxn: 20 }),
    });
    assert.equal(otherGift.status, 201);

    await email.fill("destinatario@example.com");
    await handle.fill("@" + recipient.handle);
    await page.getByRole("button", { name: "Enviar regalo · $20" }).click();
    await page.getByText("Tu saldo disponible no alcanza para este regalo.").waitFor();
    await page.waitForFunction(() => document.querySelector("#balance")?.textContent?.includes("10.00"));
    await measure("Saldo insuficiente");
    await page.getByRole("button", { name: "Usar CoDi QR" }).click();
    assert.equal(await qr.getAttribute("aria-pressed"), "true");
    assert.equal(await handle.inputValue(), "@" + recipient.handle);
    await measure("Formulario CoDi");

    const checkout = page.waitForResponse((response) => response.url().endsWith("/v1/charges/codi/fund"));
    await page.getByRole("button", { name: "Generar QR de regalo · $20" }).click();
    const charge = chargeSchema.parse(await (await checkout).json());
    await page.getByRole("img", { name: "Código QR CoDi para regalar créditos" }).waitFor();
    await measure("QR pendiente");
    const payment = await f.makeCharge(charge);
    assert.equal((await f.postWebhook(JSON.stringify(payment))).status, 200);
    await page.getByText("Regalo enviado", { exact: true }).waitFor();
    await measure("Confirmación CoDi");
    assert.equal((await sender.snapshot()).balance_mxn, "10.000000");
    assert.equal((await recipient.snapshot()).balance_mxn, "40.000000");
    assert.deepEqual(errors, []);
  });
