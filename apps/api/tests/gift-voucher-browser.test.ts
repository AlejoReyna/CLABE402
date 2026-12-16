import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { giftVoucherResponseSchema } from "@refillmx/shared";
import type { GiftVoucherResponse } from "@refillmx/shared";
import { chromium } from "playwright";
import type { Page } from "playwright";
import { fixture } from "./fixture.js";

const skip = !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER;
const launch = () => chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });

/** Width and height straight from the PNG IHDR chunk. */
function pngSize(bytes: Buffer) {
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "PNG signature");
  assert.equal(bytes.subarray(12, 16).toString("ascii"), "IHDR");
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

async function layout(page: Page) {
  return page.evaluate(() => {
    const elements = [document.documentElement, document.querySelector<HTMLElement>(".view-stage") ?? document.body];
    return {
      overflowX: elements.map((element) => element.scrollWidth - element.clientWidth),
      inlineStyles: document.querySelectorAll("[style]").length,
      violation: document.documentElement.dataset.cspViolation,
    };
  });
}

test("Kubo issues a gift voucher with a code, copies it and downloads a 1200×1200 card at 396×560 under Tauri CSP",
  { skip, timeout: 40_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const sender = await f.session();
    await f.seed(sender.id, 80_000_000n);
    const { app: { security: { csp } } } = JSON.parse(await readFile(
      new URL("../../desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8",
    ));
    const browser = await launch();
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 396, height: 560 }, reducedMotion: "reduce", acceptDownloads: true });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: f.url });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript(({ origin, key }) => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} });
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
      const result = await layout(page);
      assert.ok(result.overflowX.every((x) => x <= 0), state + " " + JSON.stringify(result.overflowX));
      assert.equal(result.inlineStyles, 0, state);
      assert.equal(result.violation, undefined, state);
    };

    await page.goto(f.url);
    await page.locator('#live[data-online="true"]').waitFor();
    await page.getByRole("tab", { name: "Recargar" }).click();
    await page.getByRole("button", { name: "Regalar", exact: true }).click();

    const voucherMode = page.getByRole("button", { name: "Código CLBE" });
    const email = page.locator("#gift-email");
    await voucherMode.click();
    assert.equal(await voucherMode.getAttribute("aria-pressed"), "true");
    assert.equal(await page.getByRole("button", { name: "Transferir saldo" }).getAttribute("aria-pressed"), "false");
    assert.ok(await page.locator("#gift-recipient").isHidden());
    assert.ok(await page.locator("#gift-sender-name").isVisible());
    assert.equal(await page.locator("#gift-sender-name").getAttribute("placeholder"), "Tu nombre");
    await page.getByRole("button", { name: "$50", exact: true }).click();
    const issue50 = page.getByRole("button", { name: "Emitir código · $50" });
    assert.ok(await issue50.isEnabled());
    await measure("Formulario de voucher");

    await issue50.click();
    await page.getByText("Escribe un correo válido.").waitFor();
    await email.fill("amigo@example.com");
    await page.locator("#gift-sender-name").fill("Ramón Hernández");
    await page.locator("#gift-note-input").fill("Para que le eches ganas.");

    // Happy path: the API answers for real; only email_dispatched is flipped, as if the Lambda had sent it.
    let issued: GiftVoucherResponse | undefined;
    await page.route(f.url + "/v1/gifts/vouchers", async (route) => {
      const response = await route.fetch();
      issued = giftVoucherResponseSchema.parse(await response.json());
      await route.fulfill({ response, json: { ...issued, email_dispatched: true } });
    }, { times: 1 });
    await issue50.click();
    await page.getByRole("status").filter({ hasText: "Voucher de $50.00 MXN emitido para amigo@example.com" }).waitFor();
    assert.ok(issued);
    assert.equal(issued.amount_mxn, "50.000000");
    assert.equal(issued.balance_mxn, "30.000000");
    const card = page.getByRole("figure");
    await card.waitFor();
    assert.equal(await page.locator("#voucher-code").textContent(), issued.code);
    assert.equal(await page.locator("#voucher-amount").textContent(), "$50");
    assert.equal(await page.locator("#voucher-from-name").textContent(), "Ramón Hernández");
    assert.match(await page.locator("#voucher-from-meta").textContent() ?? "", new RegExp("^@" + sender.handle + " · \\d{1,2} [a-z]{3} \\d{4}$"));
    assert.equal(await page.locator("#voucher-from-note").textContent(), "«Para que le eches ganas.»");
    assert.match(await card.getAttribute("aria-labelledby").then((id) => page.locator("#" + id).textContent()) ?? "", new RegExp(issued.code));
    await page.getByText("Este código no se vuelve a mostrar.").waitFor();
    await page.getByText("También enviamos la tarjeta a amigo@example.com.").waitFor();
    await page.getByText(/^Vence el \d{1,2} [a-z]{3} \d{4}\. Si nadie lo canjea, el monto regresa a tu saldo\.$/).waitFor();
    await page.waitForFunction(() => document.querySelector("#balance")?.textContent?.includes("30.00"));
    assert.equal((await sender.snapshot()).balance_mxn, "30.000000");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "voucher-copy");
    await measure("Voucher emitido");

    await page.getByRole("button", { name: "Copiar código" }).click();
    await page.getByText("Código copiado: " + issued.code + ".").waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), issued.code);

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Descargar tarjeta" }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), "clabe402-voucher-" + issued.code + ".png");
    const png = await readFile(await file.path());
    assert.deepEqual(pngSize(png), [1200, 1200]);
    // The PNG opens as an image and the code is drawn (non-black pixels inside the dashed box).
    const decoded = await page.evaluate(async (base64) => {
      const image = new Image();
      image.src = "data:image/png;base64," + base64;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const corner = [...ctx.getImageData(10, 10, 1, 1).data];
      const cardPixel = [...ctx.getImageData(160, 400, 1, 1).data];
      const box = ctx.getImageData(700, 950, 300, 50).data;
      let bright = 0;
      for (let i = 0; i < box.length; i += 4) if (box[i]! > 200) bright++;
      return { size: [image.naturalWidth, image.naturalHeight], corner, cardPixel, bright };
    }, png.toString("base64"));
    assert.deepEqual(decoded.size, [1200, 1200]);
    assert.deepEqual(decoded.corner, [26, 26, 26, 255]);
    assert.ok(decoded.cardPixel[0]! > 180 && decoded.cardPixel[1]! > 140, "gold card face: " + decoded.cardPixel.join(","));
    assert.ok(decoded.bright > 300, "code drawn in the dashed box: " + decoded.bright);
    await page.getByText("Tarjeta descargada como imagen PNG.").waitFor();

    // Already saved: «Regalar otro» goes straight back to the form, still in voucher mode.
    await page.getByRole("button", { name: "Regalar otro" }).click();
    assert.ok(await page.locator("#gift-voucher").isHidden());
    assert.equal(await email.inputValue(), "");
    assert.equal(await voucherMode.getAttribute("aria-pressed"), "true");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "gift-email");

    // Email not sent: the code is still the thing on screen. Clipboard failure falls back to a selection.
    await page.getByRole("button", { name: "$10", exact: true }).click();
    await email.fill("otra@example.com");
    const second = page.waitForResponse((response) => response.url().endsWith("/v1/gifts/vouchers"));
    await page.getByRole("button", { name: "Emitir código · $10" }).click();
    const secondVoucher = giftVoucherResponseSchema.parse(await (await second).json());
    assert.equal(secondVoucher.email_dispatched, false);
    await page.getByText("No pudimos enviar el correo; comparte el código tú.").waitFor();
    assert.equal(await page.locator("#voucher-code").textContent(), secondVoucher.code);
    assert.ok(await page.locator("#voucher-code").isVisible());
    assert.equal(await page.locator("#voucher-from-name").textContent(), "@" + sender.handle);
    assert.ok(await page.locator("#voucher-from-note").isHidden());
    await measure("Correo no enviado");
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error("denied"));
    });
    await page.getByRole("button", { name: "Copiar código" }).click();
    await page.getByText(/No se pudo copiar\. El código quedó seleccionado/).waitFor();
    assert.equal(await page.evaluate(() => window.getSelection()?.toString()), secondVoucher.code);

    // Not saved yet: the first «Regalar otro» only warns.
    await page.getByRole("button", { name: "Regalar otro" }).click();
    await page.getByText("Aún no copias ni descargas el código. Si sales, no podrás verlo otra vez.").waitFor();
    assert.ok(await page.locator("#gift-voucher").isVisible());
    await page.getByRole("button", { name: "Salir sin guardar" }).click();
    assert.ok(await page.locator("#gift-voucher").isHidden());
    await page.waitForFunction(() => document.querySelector("#balance")?.textContent?.includes("20.00"));

    // Not enough balance: the button is disabled and says why.
    await page.getByRole("button", { name: "$50", exact: true }).click();
    assert.ok(await page.getByRole("button", { name: "Emitir código · $50" }).isDisabled());
    await page.getByText("Necesitas $50 de saldo. Recarga y vuelve.").waitFor();
    assert.equal(await page.getByRole("button", { name: "Emitir código · $50" }).getAttribute("aria-describedby"), "gift-voucher-hint");
    await measure("Saldo insuficiente");

    // Stale balance: another client spends it first, so the API answers 402 and the UI shows its message.
    // The other spend runs while the UI's request is in flight: done before the click, the balance event
    // could reach the page first and disable the button (the race that made this test flaky in CI).
    await page.getByRole("button", { name: "$20", exact: true }).click();
    let otherStatus = 0;
    await page.route(f.url + "/v1/gifts/vouchers", async (route) => {
      const other = await fetch(f.url + "/v1/gifts/vouchers", {
        method: "POST",
        headers: { ...sender.headers, "Content-Type": "application/json" },
        body: JSON.stringify({ recipient_email: "tercera@example.com", amount_mxn: 20 }),
      });
      otherStatus = other.status;
      await route.continue();
    }, { times: 1 });
    await email.fill("cuarta@example.com");
    await page.getByRole("button", { name: "Emitir código · $20" }).click();
    await page.getByText("Saldo disponible insuficiente para emitir este voucher.").waitFor();
    assert.equal(otherStatus, 201);
    await page.waitForFunction(() => document.querySelector("#balance")?.textContent?.includes("0.00"));
    assert.ok(await page.getByRole("button", { name: "Emitir código · $20" }).isDisabled());
    await page.getByText("Necesitas $20 de saldo. Recarga y vuelve.").waitFor();
    assert.equal((await sender.snapshot()).balance_mxn, "0.000000");

    // The other ways to gift are still there.
    await page.getByRole("button", { name: "CoDi QR" }).click();
    assert.ok(await page.locator("#gift-recipient").isVisible());
    // QR also takes the sender: it goes out as the payment's supporter name.
    assert.ok(await page.locator("#gift-sender-name").isVisible());
    assert.equal(await page.locator("#gift-recipient").getAttribute("placeholder"), "Ej. Ana · @cuenta si ya tiene Clabe402");
    await page.getByRole("button", { name: "Generar QR de regalo · $20" }).waitFor();
    assert.deepEqual(errors, []);
  });

test("the voucher card fits a phone screen", { skip, timeout: 25_000 }, async (t) => {
  const f = await fixture();
  t.after(f.close);
  const sender = await f.session();
  await f.seed(sender.id, 20_000_000n);
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 375, height: 812 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(({ origin, key }) => {
    localStorage.setItem("refillmx-origin", origin);
    localStorage.setItem("refillmx-key", key);
  }, { origin: f.url, key: sender.key });
  await page.goto(f.url);
  await page.getByRole("button", { name: "Regalar", exact: true }).click();
  await page.getByRole("button", { name: "Código CLBE" }).click();
  await page.getByRole("button", { name: "$10", exact: true }).click();
  await page.locator("#gift-email").fill("amigo@example.com");
  await page.locator("#gift-note-input").fill("x".repeat(140));
  await page.getByRole("button", { name: "Emitir código · $10" }).click();
  await page.getByText("Este código no se vuelve a mostrar.").waitFor();
  const result = await layout(page);
  assert.ok(result.overflowX.every((x) => x <= 0), JSON.stringify(result.overflowX));
  const box = await page.locator(".voucher-card").boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 375, JSON.stringify(box));
  const code = await page.locator("#voucher-code").boundingBox();
  assert.ok(code && box && code.x + code.width <= box.x + box.width, "code inside the card");
  assert.deepEqual(errors, []);
});
