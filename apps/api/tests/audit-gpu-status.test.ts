import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fixture, listen } from "./fixture.js";
import { UpstreamHttp } from "../src/adapters/upstream.js";
import { Hono } from "hono";

const adminKey = "c".repeat(40);
const email = "admin-gpu@clabe402.test";
let env: Awaited<ReturnType<typeof fixture>>;
let ec2Reads = 0;
const checked = "2026-12-16T23:00:00.000Z";

before(async () => {
  env = await fixture(false, undefined, undefined, {
    adminApiKey: adminKey, adminOtpEmail: email,
    // The public chat pill still reads the EC2 GPU (Qwen); the jury reads the Cloud Run one.
    gpuStatus: async () => { ec2Reads++; return { state: "off", since: null, normal_seconds: 150, checked_at: checked }; },
    auditGpuStatus: async () => ({
      state: "ready", since: null, normal_seconds: 480, checked_at: checked, provider: "Google Cloud Run",
      gpu: "NVIDIA RTX PRO 6000 (½) 48 GB", region: "us-central1", service: "clabe402-mini", model: "gemma-4-26b",
      instances: 1, min_instances: 0,
    }),
  });
  await env.store.pool.query(`DELETE FROM rate_limits WHERE scope LIKE 'admin-otp:%' OR scope LIKE 'admin-otp-verify:%'
    OR scope LIKE 'audit%'`);
});

after(async () => { await env.close(); });

test("la pestaña Estado del jurado muestra la GPU de Google Cloud Run, no la de AWS", async () => {
  const json = { "Content-Type": "application/json" };
  assert.equal((await fetch(env.url + "/v1/admin/auth/request-code", {
    method: "POST", headers: json, body: JSON.stringify({ email }) })).status, 202);
  const verified = await fetch(env.url + "/v1/admin/auth/verify-code", {
    method: "POST", headers: json, body: JSON.stringify({ email, code: env.lastOtpCode() }) });
  const admin = (await verified.json() as { session_token: string }).session_token;
  const created = await fetch(env.url + "/v1/admin/auditors", {
    method: "POST", headers: { ...json, Authorization: "Bearer " + admin }, body: JSON.stringify({ label: "Jurado GPU" }) });
  const secret = /#g=([A-Za-z0-9_-]{32})$/.exec((await created.json() as { link_path: string }).link_path)![1];
  const exchanged = await fetch(env.url + "/v1/audit/auth/exchange", { method: "POST", headers: json, body: JSON.stringify({ secret }) });
  const token = (await exchanged.json() as { token: string }).token;

  const readsBefore = ec2Reads;
  const res = await fetch(env.url + "/v1/audit/status", { headers: { Authorization: "Bearer " + token } });
  assert.equal(res.status, 200);
  const body = await res.json() as { model: string; gpu: Record<string, unknown> };
  // The Modelo card names the model on that GPU, not the legacy primary upstream (Qwen on EC2).
  assert.equal(body.model, "gemma-4-26b");
  assert.equal(body.gpu.state, "ready");
  assert.equal(body.gpu.provider, "Google Cloud Run");
  assert.equal(body.gpu.model, "gemma-4-26b");
  assert.equal(body.gpu.instances, 1);
  assert.equal(ec2Reads, readsBefore, "the jury view does not ask EC2");
});

test("el cliente del modelo recuerda cuándo contestó, sin llamadas extra", async () => {
  const upstream = new Hono();
  let calls = 0;
  upstream.get("/v1/models", (c) => { calls++; return c.json({ data: [] }); });
  upstream.post("/v1/chat/completions", (c) => { calls++; return c.json({ choices: [] }); });
  const server = await listen(upstream);
  try {
    const client = new UpstreamHttp(server.url + "/v1", "k");
    assert.equal(client.lastAnswerAt, undefined);
    await client.complete({ model: "x", messages: [] } as never, "x", 16);
    assert.ok((client.lastAnswerAt as Date | undefined) instanceof Date);
    assert.equal(calls, 1);
  } finally { server.close(); }
});
