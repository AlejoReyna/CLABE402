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
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png",
};

test("chat: assistant ```html blocks render a sandboxed preview iframe",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 90_000 }, async (t) => {
    const f = await fixture(true);
    t.after(f.close);
    const browser = await chromium.launch({
      executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER,
    });
    t.after(() => browser.close());

    const now = Date.now();
    const threads = [{
      id: "html-artifact",
      title: "Demo HTML",
      updatedAt: now,
      messages: [{
        id: "a",
        role: "assistant",
        at: now,
        text: "Aquí va el artefacto:\n\n```html\n<style>#probe{color:rgb(255,0,0)}</style><h1 id=\"probe\">Hola artefacto</h1>"
          + "<script>document.getElementById(\"probe\").dataset.ran=\"1\"</script>\n```",
      }],
    }];

    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
  await context.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, (route) =>
    route.fulfill({ status: 200, contentType: "text/css", body: "" }));
    const page = await context.newPage();
    page.on("pageerror", (error) => assert.fail(error.message));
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
    // Init scripts also run inside the sandboxed preview, where localStorage throws.
    await page.addInitScript((stored) => { if (window.origin !== "null") localStorage.setItem("rfl.chat.threads", JSON.stringify(stored)); }, threads);
    await page.goto(ORIGIN + "/");
    await page.waitForSelector("#home:not([hidden])");
    await page.click(".thread-open");
    await page.waitForSelector(".html-artifact iframe");

    const sandbox = await page.getAttribute(".html-artifact iframe", "sandbox");
    assert.ok(sandbox?.includes("allow-scripts"));
    assert.ok(!sandbox?.includes("allow-same-origin"));

    assert.match(await page.getAttribute(".html-artifact iframe", "src") ?? "", /artifact\.html$/);

    // Inline CSS and JS must run inside the preview even though the chat page's CSP forbids both.
    const frame = page.frameLocator(".html-artifact iframe");
    await frame.locator("#probe[data-ran]").waitFor();
    assert.equal(await frame.locator("#probe").textContent(), "Hola artefacto");
    assert.equal(await frame.locator("#probe").evaluate((el) => getComputedStyle(el).color), "rgb(255, 0, 0)");

    await page.click('.html-artifact button:has-text("Código")');
    await page.waitForSelector(".html-artifact pre:not([hidden]) code");
    assert.match(await page.textContent(".html-artifact pre code") ?? "", /Hola artefacto/);

    await context.close();
  });