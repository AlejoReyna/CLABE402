import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright";
import { fixture } from "./fixture.js";

test("Conectar tab fits 396×560 under Tauri CSP, hides the key and writes Kimi Code config in two steps",
  { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 25_000 }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const user = await f.session();
    await f.seed(user.id, 20_000_000n);
    const { app: { security: { csp } } } = JSON.parse(await readFile(
      new URL("../../desktop/src-tauri/tauri.conf.json", import.meta.url), "utf8",
    ));
    const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
    t.after(() => browser.close());
    const shots = process.env.CONNECT_SHOTS;
    const context = await browser.newContext({
      viewport: { width: 396, height: 560 }, reducedMotion: "reduce", deviceScaleFactor: shots ? 2 : 1,
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: f.url });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // A string, not a function: tsx would inject its __name helper into a serialized function.
    // Minimal Tauri IPC double: in-memory files for the two Conectar commands, null for everything else.
    await page.addInitScript(`
      const files = { "kimi-code": "# mío\\ndefault_model = \\"otro/m\\"\\n\\n[providers.otro]\\ntype = \\"kimi\\"\\n" };
      window.__connectFiles = files;
      Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {
        transformCallback: () => 1,
        invoke: async (cmd, args) => {
          if (cmd === "read_client_config") return files[args.target] ?? null;
          if (cmd === "write_client_config") { files[args.target] = args.content; return "~/.kimi-code/config.toml"; }
          return null;
        },
      } });
      localStorage.setItem("refillmx-origin", ${JSON.stringify(f.url)});
      localStorage.setItem("refillmx-key", ${JSON.stringify(user.key)});
      document.addEventListener("securitypolicyviolation", (event) => {
        document.documentElement.dataset.cspViolation = event.violatedDirective;
      });
    `);
    await page.route(f.url + "/", async (route) => {
      const response = await route.fetch();
      await route.fulfill({ response, headers: { ...response.headers(), "Content-Security-Policy": csp } });
    });

    const measure = async (state: string) => {
      const layout = await page.evaluate(() => {
        const elements = [document.documentElement, document.querySelector<HTMLElement>(".view-stage")!];
        return {
          overflow: elements.map((element) => ({ x: element.scrollWidth - element.clientWidth, y: element.scrollHeight - element.clientHeight })),
          // Playwright's screenshot caret hiding leaves style="" on inputs; only real inline styles count.
          inlineStyles: document.querySelectorAll('[style]:not([style=""])').length,
          violation: document.documentElement.dataset.cspViolation,
        };
      });
      assert.ok(layout.overflow.every(({ x, y }) => x <= 0 && y <= 0), state + " " + JSON.stringify(layout.overflow));
      assert.equal(layout.inlineStyles, 0, state);
      assert.equal(layout.violation, undefined, state);
      if (shots) await page.screenshot({ path: `${shots}/conectar-${state}.png` });
    };

    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    await page.goto(f.url);
    await page.locator('#live[data-online="true"]').waitFor().catch((error) => { throw new Error(errors.join(" | ") || String(error)); });
    await page.getByRole("tab", { name: "Conectar" }).click();
    const preview = page.locator("#connect-preview");
    await page.waitForFunction(() => document.querySelector("#connect-preview")?.textContent?.includes("refill.") === false
      && document.querySelector("#connect-preview")?.textContent?.includes("/v1"));
    assert.ok(!(await preview.textContent())!.includes(user.key), "preview masks the key");
    await measure("kimi");

    await page.getByRole("button", { name: "Configurar por mí" }).click();
    await page.getByText("Se escribirá ~/.kimi-code/config.toml").waitFor();
    await measure("confirmar");
    await page.getByRole("button", { name: "Confirmar" }).click();
    await page.getByText("Listo: ~/.kimi-code/config.toml").waitFor();
    const written = await page.evaluate(() => (window as unknown as { __connectFiles: Record<string, string> }).__connectFiles["kimi-code"] ?? "");
    assert.ok(written.startsWith("# mío\ndefault_model = \"otro/m\""));
    assert.ok(written.includes(`api_key = "${user.key}"`));
    await measure("listo");

    await page.getByRole("button", { name: "Cursor" }).click();
    assert.equal(await page.getByRole("button", { name: "Configurar por mí" }).isHidden(), true);
    await page.getByRole("button", { name: "Copiar", exact: true }).click();
    await page.getByText("Copiado con tu llave").waitFor();
    assert.ok((await page.evaluate(() => navigator.clipboard.readText())).includes(user.key));
    await measure("cursor");

    await page.getByRole("button", { name: "Copiar comando" }).click();
    const command = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(command, `curl -fsSL ${f.url}/install.sh | sh -s -- ${f.url}`);
    await page.getByRole("button", { name: "Continue" }).click();
    await measure("continue");
    assert.deepEqual(errors, []);
  });
