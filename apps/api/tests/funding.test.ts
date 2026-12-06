import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { chromium } from "playwright";
import { chargeSchema, eventSchema, readSse } from "@refillmx/shared";
import { fixture } from "./fixture.js";

test("V-15 funding checkout credits the handle once and Kubo displays the gift",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 25_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const recipient = await f.session();
    const unrelated = await f.session();
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());
    const companion = await browser.newPage();
    await companion.addInitScript((key) => localStorage.setItem("refillmx-key", key), recipient.key);
    await companion.goto(f.url);
    await companion.getByText("En vivo", { exact: true }).waitFor();
    await companion.getByRole("button", { name: "Silenciar" }).click();
    await companion.reload();
    await companion.getByRole("button", { name: "Activar sonido" }).waitFor();
    await companion.getByText("En vivo", { exact: true }).waitFor();
    await companion.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: f.url });
    await companion.getByRole("button", { name: "Copiar enlace de créditos" }).click();
    await companion.getByText("Enlace de créditos copiado.", { exact: true }).waitFor();
    const publicLink = await companion.evaluate(() => navigator.clipboard.readText());
    assert.equal(publicLink, f.url + "/fund/@" + recipient.handle);
    const badgeUrl = f.url + "/badge/" + recipient.handle + ".svg";
    const badge = companion.locator("#fund-badge-preview");
    await companion.waitForFunction(() =>
      (document.querySelector<HTMLImageElement>("#fund-badge-preview")?.naturalWidth ?? 0) > 0);
    assert.equal(await badge.getAttribute("src"), badgeUrl);
    const markdown = `[![Fund my tokens en RefillMX](${badgeUrl})](${publicLink})`;
    await companion.getByRole("button", { name: "Copiar Markdown" }).click();
    await companion.getByText("Markdown copiado.", { exact: true }).waitFor();
    assert.equal(await companion.evaluate(() => navigator.clipboard.readText()), markdown);
    await companion.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
    await companion.getByRole("button", { name: "Copiar Markdown" }).click();
    const webMarkdown = companion.getByRole("textbox", { name: "Markdown para el README de GitHub" });
    assert.equal(await webMarkdown.inputValue(), markdown);
    assert.ok(await webMarkdown.evaluate((input: HTMLInputElement) =>
      input.readOnly && document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length));
    const desktopLayout = await browser.newPage({ viewport: { width: 396, height: 560 } });
    await desktopLayout.addInitScript(({ origin, key }) => {
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {} });
      localStorage.setItem("refillmx-origin", origin);
      localStorage.setItem("refillmx-key", key);
      Object.defineProperty(navigator, "clipboard", { value: undefined });
    }, { origin: f.url, key: recipient.key });
    await desktopLayout.goto(f.url);
    await desktopLayout.getByRole("button", { name: "Copiar enlace de créditos" }).click();
    await desktopLayout.getByText("Copia el enlace seleccionado.", { exact: true }).waitFor();
    const selectableLink = desktopLayout.getByRole("textbox", { name: "Enlace público para recibir créditos de API" });
    assert.equal(await selectableLink.inputValue(), publicLink);
    assert.ok(await selectableLink.evaluate((input: HTMLInputElement) =>
      document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length));
    await desktopLayout.close();
    const sponsor = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors: string[] = [];
    sponsor.on("pageerror", (error) => errors.push(error.message));
    companion.on("pageerror", (error) => errors.push(error.message));
    assert.equal((await sponsor.goto(publicLink))?.status(), 200);
    await sponsor.getByRole("heading", { name: "Fondea créditos de API para @" + recipient.handle }).waitFor();
    await sponsor.getByText(/no retirables en efectivo/).waitFor();
    assert.equal(await sponsor.getByRole("button", { name: /retir|transfer|dispers/i }).count(), 0);
    assert.equal(await sponsor.getByRole("link", { name: /retir|transfer|dispers/i }).count(), 0);
    await sponsor.getByLabel("Tu nombre").fill("Ada");
    await sponsor.getByLabel("Nota").fill("Para que termines el PR <3");
    const created = sponsor.waitForResponse((response) => response.url().endsWith("/v1/charges/codi/fund"));
    await sponsor.getByRole("button", { name: "Comprar créditos con CoDi" }).click();
    const creation = await created;
    assert.equal(creation.status(), 201);
    const charge = chargeSchema.parse(await creation.json());
    await sponsor.getByRole("img", { name: "Código QR CoDi para escanear" }).waitFor();
    assert.equal((await recipient.snapshot()).pending_charge, null);

    const stream = await fetch(f.url + "/v1/events", { headers: recipient.headers, signal: AbortSignal.timeout(8000) });
    const frames = readSse(stream.body!);
    const received = frames.next();
    const payment = await f.makeCharge(charge);
    const body = JSON.stringify(payment);
    const posts = await Promise.all([
      f.postWebhook(body), f.postWebhook(body),
      f.postWebhook(JSON.stringify({ ...payment, transactionId: randomUUID() })),
    ]);
    assert.deepEqual(posts.map((response) => response.status), [200, 200, 200]);
    assert.equal((await f.postWebhook(JSON.stringify({ ...payment, amount: 50 }))).status, 422);
    const frame = (await received).value!;
    assert.equal(frame.event, "GIFT_RECEIVED");
    assert.deepEqual(eventSchema.parse(JSON.parse(frame.data)), {
      type: "GIFT_RECEIVED", balance_mxn: "20.000000", amount_mxn: "20.000000", charge_id: charge.id,
      supporter_name: "Ada", supporter_note: "Para que termines el PR <3",
      codi: { confirmed_topups_mxn: "20.000000", estimated_savings_mxn: "1.100000" },
    });
    await frames.return(undefined);
    await companion.getByText("¡Créditos de API recibidos!").waitFor();
    await companion.locator("#gift-note").getByText("Para que termines el PR <3").waitFor();
    assert.match(await companion.locator("#status-detail").innerText(), /Ada compró .*20.00/);
    await sponsor.getByText("Pago confirmado. Créditos acreditados a @" + recipient.handle + ".").waitFor();
    assert.match(await companion.locator("#codi-savings").innerText(), /1.10 MXN/);
    const snapshot = await recipient.snapshot();
    assert.deepEqual(snapshot.codi, { confirmed_topups_mxn: "20.000000", estimated_savings_mxn: "1.100000" });
    assert.equal(snapshot.balance_mxn, "20.000000");
    assert.equal(snapshot.recent.filter((entry) => entry.type === "TOPUP_CODI").length, 1);
    assert.equal((await f.store.events(recipient.id, "0")).length, 1);
    assert.equal((await unrelated.snapshot()).balance_mxn, "0.000000");
    assert.deepEqual(errors, []);
  });

test("V-15 validates public purchases and supports Push and links",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const { handle, headers, snapshot } = await f.session();
    const post = (payload: object) => fetch(f.url + "/v1/charges/codi/fund", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const purchase = { handle, method: "qr", amount_mxn: 10 };
    assert.equal((await fetch(f.url + "/fund/missing")).status, 404);
    assert.equal((await post({ ...purchase, handle: "missing" })).status, 404);
    assert.equal((await post({ ...purchase, amount_mxn: 5 })).status, 400);
    assert.equal((await post({ ...purchase, supporter_note: "a".repeat(141) })).status, 400);
    assert.equal((await post({ ...purchase, method: "push" })).status, 400);
    assert.equal((await post({ ...purchase, destination: "invalid" })).status, 400);
    assert.equal((await fetch(f.url + "/v1/withdrawals", { method: "POST", headers })).status, 404);
    for (const method of ["push", "link"] as const) {
      const result = await post({ ...purchase, method, ...(method === "push" ? { phone_mx: "5500000011" } : {}) });
      assert.equal(result.status, 201);
      const charge = chargeSchema.parse(await result.json());
      assert.equal(charge.method, method);
      assert.equal(Boolean(charge.payment_url), method === "link");
      assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(charge)))).status, 200);
    }
    assert.equal((await snapshot()).balance_mxn, "20.000000");
  });
