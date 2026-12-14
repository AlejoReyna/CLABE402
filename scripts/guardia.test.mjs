import test from "node:test";
import assert from "node:assert/strict";
import { checks, readStream, send, transition, windowActive } from "./guardia.mjs";

test("horarios de Monterrey y horas facturables previstas", () => {
  const at = s => Date.parse("2026-12-" + s + ":00-06:00");
  assert.equal(windowActive(at("15T21:59"), "full"), false);
  assert.equal(windowActive(at("15T22:00"), "full"), true);
  assert.equal(windowActive(at("16T01:59"), "day"), true);
  assert.equal(windowActive(at("16T02:00"), "day"), false);
  assert.equal(windowActive(at("19T05:59"), "day"), false);
  assert.equal(windowActive(at("19T06:00"), "day"), true);
  assert.equal(windowActive(at("19T23:59"), "full"), true);
  assert.equal(windowActive(at("20T00:00"), "full"), false);
  for (const [plan, total] of [["full", 98], ["day", 76]]) {
    const hours = Array.from({ length: 120 }, (_, i) => at("15T00:00") + i * 3600000);
    assert.equal(hours.filter(h => windowActive(h, plan)).length, total);
  }
});

const sse = (...parts) => new Response(new ReadableStream({ start(c) {
  for (const part of parts) c.enqueue(new TextEncoder().encode(part));
  c.close();
} }), { headers: { "Content-Type": "text/event-stream" } });
const token = 'data: {"choices":[{"delta":{"content":"OK"}}]}\r\n\r\n';
const done = "data: [DONE]\n\n";

test("texto fragmentado y cierre, sin contar comentarios ni razonamiento", async () => {
  assert.ok(await readStream(sse(": ping\n", token.slice(0, 5), token.slice(5), done)));
  await assert.rejects(readStream(sse(token)), /sin_DONE/);
  await assert.rejects(readStream(sse(': ping\ndata: {"choices":[{"delta":{"reasoning":"x"}}]}\n', done)), /sin_texto/);
  await assert.rejects(readStream(sse('data: {"error":{}}\n', done)), /error_SSE/);
});

test("aviso inicial, deduplicación y recuperación", () => {
  assert.equal(transition(undefined, "ok"), undefined);
  assert.equal(transition(undefined, "timeout"), "alerta");
  assert.equal(transition("timeout", "timeout"), undefined);
  assert.equal(transition("timeout", "ok"), "recuperado");
});

test("el modo pasivo no inicia GPU y el activo solo pide Gemma", async t => {
  const urls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    urls.push(url);
    if (url.endsWith("/health")) return Response.json({status:"ok"});
    if (url.endsWith("/chat/")) return new Response("<title>CLABE402 · Chat</title>");
    if (url.endsWith("/chat-models")) return Response.json({default:"gemma-4-26b", data:[{id:"gemma-4-26b",available:true}]});
    if (url.endsWith("/gpu/status")) return Response.json({state:"off"});
    if (url.endsWith("/chat/completions") && JSON.parse(options.body).model === "gemma-4-26b") return sse(token, done);
    return new Response("", {status: 500});
  });
  assert.ok((await checks("test", false)).every(r => r.status === "ok"));
  assert.equal(urls.length, 4);
  assert.ok(!urls.some(u => /warmup|completions/.test(u)));
  const active = await checks("test", true);
  assert.equal(active.length, 5);
  assert.ok(active.every(r => r.status === "ok"));
});

test("webhook entrega solo la alerta y detecta un fallo de entrega", async t => {
  const event = {service:"chat",event:"alerta",status:"HTTP_503",ms:120};
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_, options) => {
    sent.push(JSON.parse(options.body));
    return new Response("", {status:sent.length === 1 ? 503 : 200});
  });
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "log", () => {});
  assert.equal(await send("https://example.invalid", event), false);
  assert.equal(await send("https://example.invalid", event), true);
  assert.deepEqual(sent, [event, event]);
});
