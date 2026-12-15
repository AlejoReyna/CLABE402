import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { fixture } from "./fixture.js";
import type { WebSearchProvider } from "../src/ports/services.js";

const dist = fileURLToPath(new URL("../../chat/dist/", import.meta.url));
const ORIGIN = "https://chat.example";
const types: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff",
};

const web: WebSearchProvider = {
  async search() { return [{ title: "Clima hoy en CDMX", url: "https://example.com/clima", snippet: "Soleado" }]; },
  async fetch(url) { return { url, text: "x" }; },
};

test("chat: la búsqueda en vivo muestra fuentes como chips y persisten al recargar",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 60_000 }, async (t) => {
    const f = await fixture(false, undefined, undefined, {
      webSearch: web, harness: { webToolPriceUsdMicros: 8_000n },
    });
    t.after(f.close);
    let lastMessages: Array<{ role: string; content?: unknown }> = [];
    f.state.onChatCompletion = (body) => {
      const messages = body.messages as Array<{ role: string; content?: unknown }>;
      if (!messages.some((m) => String(m.content).includes("título breve"))) lastMessages = messages;
      if (messages.some((m) => String(m.content).includes("título breve"))) {
        return Response.json({
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '"Clima en CDMX hoy"' } }],
          usage: { prompt_tokens: 30, completion_tokens: 6, total_tokens: 36 },
        });
      }
      if (!messages.some((m) => m.role === "tool")) {
        return Response.json({
          choices: [{
            index: 0, finish_reason: "tool_calls",
            message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: "clima CDMX hoy" }) } }] },
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      }
      return Response.json({
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Soleado según la fuente." } }],
        usage: { prompt_tokens: 20, completion_tokens: 7, total_tokens: 27 },
      });
    };
    const browser = await chromium.launch({
      executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER,
    });
    t.after(() => browser.close());
    const serve = (route: import("playwright").Route) => (async () => {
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
    })();
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    await page.route(ORIGIN + "/**", serve);
    await page.goto(ORIGIN + "/");
    await page.waitForSelector("#home:not([hidden])");
    // Cuenta anónima con saldo, creada por la misma ruta que usa el chat.
    const key = await page.evaluate(async () => {
      const response = await fetch("/v1/demo/session", { method: "POST" });
      const body = await response.json() as { api_key: string };
      localStorage.setItem("rfl.k", body.api_key);
      return body.api_key;
    });
    const accountId = await f.store.authenticate(key);
    assert.ok(accountId);
    await f.seed(accountId, 5_000_000n);
    await page.reload();
    await page.waitForSelector("#home:not([hidden])");
    await page.fill("#input", "¿Cómo está el clima hoy en CDMX? Busca en internet.");
    await page.click("#send");
    await page.waitForSelector(".source-chip", { timeout: 15_000 });
    const chip = page.locator(".source-chip").first();
    assert.equal(await chip.getAttribute("href"), "https://example.com/clima");
    assert.equal(await chip.getAttribute("target"), "_blank");
    assert.match(await chip.getAttribute("rel") ?? "", /noopener/);
    assert.match(await page.textContent(".msg.assistant .bubble") ?? "", /Soleado según la fuente/);
    // T9: tras la primera respuesta, el mismo modelo titula el hilo (sin comillas).
    await page.waitForFunction(() =>
      [...document.querySelectorAll(".thread-title")].some((el) => el.textContent?.trim() === "Clima en CDMX hoy"),
      undefined, { timeout: 10_000 });
    await page.reload();
    await page.waitForSelector(".thread-open", { timeout: 10_000 });
    await page.click(".thread-open");
    await page.waitForSelector(".source-chip", { timeout: 10_000 });
    assert.equal(await page.locator(".source-chip").count(), 1);

    // The model is told the earlier turns are its memory, and gets them with the next message.
    await page.fill("#input", "¿Qué te pregunté antes?");
    await page.click("#send");
    // Wait for the second reply to finish (the typing bubble appears first, before the upstream call).
    await page.waitForFunction(() => [...document.querySelectorAll(".msg.assistant .bubble")]
      .filter((el) => el.textContent?.includes("Soleado según la fuente")).length >= 2, undefined, { timeout: 15_000 });
    assert.ok(lastMessages.some((m) => m.role === "system" && /son tu memoria de la conversación/.test(String(m.content))));
    assert.ok(lastMessages.some((m) => m.role === "system" && /SÍ ves los mensajes anteriores/.test(String(m.content))));
    assert.ok(lastMessages.some((m) => m.role === "user" && String(m.content).includes("clima hoy en CDMX")));
    assert.ok(lastMessages.some((m) => m.role === "assistant" && String(m.content).includes("Soleado según la fuente")));
    await page.waitForFunction(async () => {
      const response = await fetch("/v1/chat/threads", { headers: { Authorization: "Bearer " + localStorage.getItem("rfl.k") } });
      const body = await response.json() as { data: Array<{ messages: unknown[] }> };
      return body.data[0]?.messages.length === 4;
    }, undefined, { timeout: 10_000, polling: 250 });

    // The thread follows the account: another browser with only the key sees it, title and sources included.
    const other = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    t.after(() => other.close());
    const second = await other.newPage();
    second.setDefaultTimeout(10_000);
    await second.route(ORIGIN + "/**", serve);
    await second.addInitScript((saved) => localStorage.setItem("rfl.k", saved), key);
    await second.goto(ORIGIN + "/");
    await second.waitForFunction(() =>
      [...document.querySelectorAll(".thread-title")].some((el) => el.textContent?.trim() === "Clima en CDMX hoy"),
      undefined, { timeout: 10_000 });
    await second.click(".thread-open");
    await second.waitForSelector(".source-chip", { timeout: 10_000 });
    assert.equal(await second.locator(".msg.assistant").count(), 2);

    // Deleting it on one device deletes it from the account.
    second.on("dialog", (dialog) => void dialog.accept());
    await second.click(".thread-delete");
    await page.waitForFunction(async () => {
      const response = await fetch("/v1/chat/threads", { headers: { Authorization: "Bearer " + localStorage.getItem("rfl.k") } });
      return ((await response.json()) as { data: unknown[] }).data.length === 0;
    }, undefined, { timeout: 10_000, polling: 250 });
  });
