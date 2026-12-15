import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { warmupSchema } from "@refillmx/shared";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 30_000 };
const cli = fileURLToPath(new URL("../../cli/src/main.ts", import.meta.url));

test("a confirmed CoDi payment starts the GPU and /v1/warmup says how fresh its status is", integration, async (t) => {
  const f = await fixture(false, undefined, 1n);
  t.after(f.close);
  const user = await f.session();
  const charge = await f.postCharge(user.headers);
  assert.equal(f.state.modelProbes, 0);
  assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(charge)))).status, 200);
  for (let i = 0; i < 40 && f.state.modelProbes === 0; i++) await delay(25);
  assert.equal(f.state.modelProbes, 1, "the payment webhook probes (and wakes) the GPU");
  await delay(50);
  const warm = warmupSchema.parse(await (await fetch(f.url + "/v1/warmup", { method: "POST", headers: user.headers })).json());
  assert.equal(warm.status, "ready");
  assert.ok(warm.checked_at && Date.parse(warm.checked_at) <= Date.now());
  assert.equal(f.state.modelProbes, 1, "debounced: the warmup right after the payment reuses that probe");
});

test("clabe402 recargar: push CoDi, waits for the webhook, then waits for the GPU", integration, async (t) => {
  const f = await fixture(false, undefined, 1n);
  t.after(f.close);
  const user = await f.session();
  const config = await mkdtemp(join(tmpdir(), "clabe402-"));
  const child = spawn(process.execPath, ["--import", "tsx", cli, "recargar", "--centavo", "--push", "5512341234", "--esperar-gpu"], {
    env: { ...process.env, CLABE402_URL: f.url, CLABE402_API_KEY: user.key, CLABE402_CONFIG_DIR: config, CODEX_HOME: config,
      CLABE402_NO_OPEN: "1", NO_COLOR: "1" },
  });
  let out = "";
  child.stdout.on("data", (chunk) => out += chunk);
  child.stderr.on("data", (chunk) => out += chunk);
  const exited = new Promise<number | null>((resolve) => child.on("exit", resolve));
  t.after(() => child.kill());

  for (let i = 0; i < 200 && !out.includes("app bancaria"); i++) await delay(50);
  assert.match(out, /metodo=push[^\n]*estado=esperando/);
  assert.match(out, /notificacion push[^\n]*cel=\.\.1234/);
  const push = f.state.peyRequests.find((request) => request.path === "/codi/pn");
  assert.equal(push?.body.phoneNumber, "5512341234");
  assert.equal(push?.body.amount, 0.01);

  const pending = (await user.snapshot()).pending_charge;
  assert.ok(pending);
  assert.equal((await f.postWebhook(JSON.stringify(await f.makeCharge(pending)))).status, 200);
  assert.equal(await exited, 0, out);
  assert.match(out, /estado=acreditado \| saldo=0\.01 MXN/);
  assert.match(out, /GPU lista \(qwen3\.6-35b-a3b\)/);
  assert.match(out, /clabe402 seguir/);
});
