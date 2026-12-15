import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { fixture } from "./fixture.js";

const dist = fileURLToPath(new URL("../../chat/dist/", import.meta.url));
const ORIGIN = "https://chat.example";
const types: Record<string, string> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".woff": "font/woff",
};

test("F1 chat: con la GPU devolviendo 503 aparece la espera de GPU, no el error genérico",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 60_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    f.state.upstreamStatus = 503;
    const browser = await chromium.launch({
      executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER,
    });
    t.after(() => browser.close());
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await page.route(ORIGIN + "/**", async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith("/v1/")) {
        // The page keeps polling (/v1/warmup) after the assertions; once the fixture closes, the proxied
        // request fails. Abort it instead of leaving an unhandled rejection that fails a passing test.
        try {
          const response = await route.fetch({ url: f.url + url.pathname + url.search });
          return await route.fulfill({ response });
        } catch {
          return route.abort().catch(() => undefined);
        }
      }
      const file = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
      try {
        const body = await readFile(join(dist, file));
        return route.fulfill({ body, contentType: types[extname(file)] ?? "application/octet-stream" });
      } catch {
        return route.fulfill({ status: 404, body: "" });
      }
    });
    await page.goto(ORIGIN + "/");
    await page.waitForSelector("#home:not([hidden])");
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
    await page.waitForSelector("#model-button[data-ready=true]");
    await page.waitForFunction(() => document.getElementById("app")?.dataset.access === "active");
    await page.fill("#input", "hola, ¿sigues ahí?");
    await page.click("#send");
    await page.waitForSelector(".gpu-card", { timeout: 20_000 });
    assert.match(await page.textContent(".gpu-card") ?? "", /GPU arrancando/);
    assert.equal(await page.locator(".msg.notice").count(), 0, "sin aviso genérico de reintento");
    assert.deepEqual(await f.store.pool.query(
      "SELECT count(*) AS n FROM ledger_entries WHERE account_id = $1 AND type = 'USAGE_LLM'", [accountId])
      .then((r) => Number(r.rows[0].n)), 0, "sin cobro cuando la GPU no respondió");
  });
