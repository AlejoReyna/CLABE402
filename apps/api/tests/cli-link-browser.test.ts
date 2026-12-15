import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import type { BrowserContext, Page } from "playwright";
import { fixture } from "./fixture.js";

// "Configurar en otra app" with one command per app (CLI_NPX_ENABLED) and the /vincular page that approves a
// terminal. Build the UI first (pnpm --filter ui build). CLI_SHOTS=dir saves screenshots.
const dist = fileURLToPath(new URL("../../ui/dist/", import.meta.url));
const ORIGIN = "https://refill.example"; // the fixture's public origin, so approvals pass the Origin check
const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png" };
const browserTest = { skip: !process.env.TEST_DATABASE_URL || !process.env.TEST_BROWSER, timeout: 90_000 };

async function setup(t: import("node:test").TestContext, cliNpxEnabled: boolean) {
  const f = await fixture(false, undefined, undefined, { cliNpxEnabled });
  t.after(f.close);
  const browser = await chromium.launch({ executablePath: process.env.TEST_BROWSER === "chromium" ? undefined : process.env.TEST_BROWSER });
  t.after(() => browser.close());
  const errors: string[] = [];
  const shots = process.env.CLI_SHOTS;
  if (shots) await mkdir(shots, { recursive: true });
  async function open(width: number, height: number, key?: string): Promise<BrowserContext> {
    const context = await browser.newContext({ viewport: { width, height }, reducedMotion: "reduce", hasTouch: width < 600, isMobile: width < 600 });
    const ip = `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`;
    // Init scripts also run on about:blank, where localStorage throws; only the app's pages get the key.
    if (key) await context.addInitScript((value) => { if (location.protocol === "https:") localStorage.setItem("rfl.k", value); }, key);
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
      const file = url.pathname === "/acceso" ? "acceso.html" : url.pathname === "/" ? "home.html" : url.pathname === "/vincular" ? "vincular.html" : url.pathname.slice(1);
      try {
        return route.fulfill({ status: 200, body: await readFile(join(dist, file)), contentType: types[extname(file)] ?? "text/html" });
      } catch {
        return route.fulfill({ status: 404, body: "" });
      }
    });
    await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.fulfill({ status: 200, body: "", contentType: "text/css" }));
    context.on("page", (page) => {
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error" && !/40[13469]|503/.test(message.text())) errors.push(message.text()); });
    });
    return context;
  }
  const shot = async (page: Page, name: string) => { if (shots) await page.screenshot({ path: join(shots, name + ".png"), fullPage: true }); };
  return { f, open, errors, shot };
}

test("configurar en otra app: un comando por app, copiar solo el comando y la configuración manual plegada",
  browserTest, async (t) => {
    const { open, errors, shot } = await setup(t, true);
    for (const [width, height] of [[1280, 820], [375, 812]] as const) {
      const context = await open(width, height);
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const page = await context.newPage();
      await page.goto(ORIGIN + "/acceso");
      await page.getByRole("button", { name: "Configurar en otra app" }).click();
      const panel = page.getByRole("tabpanel");
      const command = page.locator("#apps-quick-code");
      await page.locator("#apps-quick").waitFor();
      assert.equal(await command.innerText(), "npx clabe402 opencode");
      assert.ok(await panel.getByText("La primera vez podrás vincular tu cuenta o canjear un voucher.").isVisible());
      assert.equal(await page.locator("#apps-manual").getAttribute("open"), null, "manual setup starts folded");
      assert.equal(await page.locator("#apps-setup-code").isVisible(), false);
      await shot(page, `${width}-1-comando`);

      await page.getByRole("button", { name: "Copiar el comando de OpenCode" }).click();
      await page.getByText("Comando copiado.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "npx clabe402 opencode", "no $, no key, no newline");

      await page.getByRole("tab", { name: "OpenCode" }).focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(await page.getByRole("tab", { name: "Claude Code" }).getAttribute("aria-selected"), "true");
      assert.equal(await command.innerText(), "npx clabe402 claude");
      await page.getByRole("button", { name: "Siguiente app" }).click();
      assert.equal(await command.innerText(), "npx clabe402 codex");
      await page.getByRole("button", { name: "Siguiente app" }).click();
      assert.equal(await command.innerText(), "npx clabe402 grok");
      await page.getByRole("button", { name: "Copiar el comando de Grok Build" }).click();
      await page.getByText("Comando copiado.", { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "npx clabe402 grok");

      await panel.getByText("Configuración manual avanzada").click();
      await page.locator("#apps-setup-code").waitFor();
      assert.match(await page.locator("#apps-setup-code").innerText(), /\[model\.clabe402\]/);
      await panel.getByText("Volver a la normalidad").click();
      assert.equal(await page.locator("#apps-reset-code").innerText(), "grok");
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
      await shot(page, `${width}-2-manual-abierta`);
      await context.close();
    }

    // A denied clipboard says so instead of claiming success.
    const denied = await open(1280, 820);
    const page = await denied.newPage();
    await page.goto(ORIGIN + "/acceso");
    // A string, so the test runner's transpiler adds no helpers that do not exist in the page.
    await page.evaluate(`Object.defineProperty(navigator, "clipboard", { value: { writeText() { return Promise.reject(new Error("denied")); } } })`);
    await page.getByRole("button", { name: "Configurar en otra app" }).click();
    await page.locator("#apps-quick").waitFor();
    await page.getByRole("button", { name: "Copiar el comando de OpenCode" }).click();
    await page.getByText("No se pudo copiar. Revisa el permiso del portapapeles.").waitFor();
    await denied.close();
    assert.deepEqual(errors, []);
  });

test("configurar en otra app: sin el paquete publicado se queda la configuración manual de siempre", browserTest, async (t) => {
  const { open, errors } = await setup(t, false);
  const context = await open(1280, 820);
  const page = await context.newPage();
  await page.goto(ORIGIN + "/acceso");
  await page.getByRole("button", { name: "Configurar en otra app" }).click();
  await page.locator("#apps-setup-code").waitFor();
  assert.equal(await page.locator("#apps-quick").isVisible(), false);
  assert.equal(await page.getByText("Configuración manual avanzada").isVisible(), false);
  assert.equal(await page.getByText("npx clabe402").count(), 0);
  await context.close();
  assert.deepEqual(errors, []);
});

test("/vincular: el código llega en el enlace, nada se aprueba sin un clic y la terminal recibe su propia llave",
  browserTest, async (t) => {
    const { f, open, errors, shot } = await setup(t, true);
    const session = await f.session();
    await f.seed(session.id, 20_000_000n);
    const authorize = async () => (await (await fetch(f.url + "/v1/device/authorize", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).json()) as { device_code: string; user_code: string };
    const status = async (code: string) => (await f.store.pool.query<{ status: string }>(
      "SELECT status FROM device_authorizations WHERE user_code = $1 ORDER BY created_at DESC LIMIT 1", [code])).rows[0]!.status;

    for (const [width, height] of [[1280, 820], [375, 812]] as const) {
      const started = await authorize();
      const context = await open(width, height, session.key);
      const page = await context.newPage();
      await page.goto(ORIGIN + "/vincular#" + started.user_code);
      assert.equal(await page.locator("#link-code").inputValue(), started.user_code);
      assert.equal(new URL(page.url()).hash, "", "the code leaves the address bar");
      await page.waitForTimeout(300);
      assert.equal(await status(started.user_code), "pending", "opening the link approves nothing");
      await page.getByRole("button", { name: "Revisar" }).click();
      await page.locator("#link-review").waitFor();
      assert.match(await page.locator("#link-review").innerText(), new RegExp(`@${session.handle}[\\s\\S]*\\$20\\.00 MXN`));
      assert.equal(await status(started.user_code), "pending", "reviewing approves nothing");
      await shot(page, `${width}-3-vincular`);
      await page.getByRole("button", { name: "Aprobar" }).click();
      await page.getByText("Terminal vinculada", { exact: false }).waitFor();
      assert.equal(await status(started.user_code), "approved");
      const token = await (await fetch(f.url + "/v1/device/token", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ device_code: started.device_code }) })).json() as { api_key: string; handle: string };
      assert.equal(token.handle, session.handle);
      assert.notEqual(token.api_key, session.key);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await shot(page, `${width}-4-vinculada`);
      await context.close();
    }

    // Reject.
    const rejected = await authorize();
    const context = await open(1280, 820, session.key);
    const page = await context.newPage();
    await page.goto(ORIGIN + "/vincular");
    await page.fill("#link-code", rejected.user_code.toLowerCase().replace("-", ""));
    await page.getByRole("button", { name: "Revisar" }).click();
    await page.getByRole("button", { name: "Rechazar" }).click();
    await page.getByText("Rechazaste la vinculación", { exact: false }).waitFor();
    assert.equal(await status(rejected.user_code), "denied");

    // An unknown code and a browser without a session. A new page: changing only the hash keeps the finished one.
    const unknown = await context.newPage();
    await unknown.goto(ORIGIN + "/vincular#BBBB-BBBB");
    await unknown.getByRole("button", { name: "Revisar" }).click();
    await unknown.getByText("Ese código no existe", { exact: false }).waitFor();
    await context.close();
    const anonymous = await open(375, 812);
    const blank = await anonymous.newPage();
    await blank.goto(ORIGIN + "/vincular#" + (await authorize()).user_code);
    await blank.getByRole("button", { name: "Revisar" }).click();
    await blank.getByRole("heading", { name: "Regístrate con tu correo" }).waitFor();
    assert.ok(await blank.locator("#link-register-email").isVisible());
    await anonymous.close();
    assert.deepEqual(errors, []);
  });
