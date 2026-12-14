import assert from "node:assert/strict";
import { test } from "node:test";
import { readSse } from "@refillmx/shared";
import { assertSafePublicUrl, createWebTools, isBlockedIp, stripHtml } from "../src/adapters/web-tools.js";
import { catalog } from "../src/domain/catalog.js";
import { money, quote } from "../src/domain/money.js";
import { fixture } from "./fixture.js";

const dbOpts = { skip: !process.env.TEST_DATABASE_URL, timeout: 15_000 };

test("isBlockedIp rejects loopback, link-local, metadata, ULA and private ranges", () => {
  for (const ip of [
    "127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254",
    "0.0.0.0", "100.64.0.1", "224.0.0.1", "::1", "::", "::ffff:127.0.0.1",
    "::ffff:169.254.169.254", "fc00::1", "fe80::1", "not-an-ip",
  ]) {
    assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`);
  }
  for (const ip of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111"]) {
    assert.equal(isBlockedIp(ip), false, `expected ${ip} to be allowed`);
  }
});

test("assertSafePublicUrl blocks unsafe schemes, credentials, internal hosts and private DNS", async () => {
  const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
  await assert.rejects(() => assertSafePublicUrl("file:///etc/passwd", publicLookup));
  await assert.rejects(() => assertSafePublicUrl("https://user:pass@example.com", publicLookup));
  await assert.rejects(() => assertSafePublicUrl("http://localhost:8787/health", publicLookup));
  await assert.rejects(() => assertSafePublicUrl("http://metadata.google.internal/", publicLookup));
  await assert.rejects(() => assertSafePublicUrl("http://169.254.169.254/latest/meta-data", publicLookup));
  await assert.rejects(() => assertSafePublicUrl("https://evil.example", async () => [{ address: "10.0.0.5", family: 4 }]));
  const ok = await assertSafePublicUrl("https://example.com/news", publicLookup);
  assert.equal(ok.hostname, "example.com");
});

test("stripHtml removes scripts/styles and preserves readable text", () => {
  const html = "<html><head><style>body{}</style><script>alert(1)</script></head><body><h1>Hola</h1><p>Mundo &amp; AI</p></body></html>";
  assert.equal(stripHtml(html), "Hola\nMundo & AI");
});

test("webTools web_search combines Google News RSS and Wikipedia without API keys", async () => {
  const runTool = createWebTools({
    lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchFn: async (input) => {
      const url = String(input);
      if (url.includes("wikipedia.org") && url.includes("list=search")) {
        return Response.json({ query: { search: [{ title: "Tigres de la UANL", snippet: "Equipo de <span>fútbol</span>" }] } });
      }
      if (url.includes("wikipedia.org") && url.includes("prop=extracts")) {
        return Response.json({ query: { pages: { "1": { extract: "Club de fútbol de Nuevo León." } } } });
      }
      if (url.includes("news.google.com/rss/search")) {
        return new Response(
          "<rss><channel><item><title>Tigres gana en el Volcán</title><source>ESPN</source><pubDate>Thu, 10 Dec 2026</pubDate><link>https://espn.example</link></item></channel></rss>",
          { status: 200, headers: { "Content-Type": "application/xml" } },
        );
      }
      return new Response("not found", { status: 404 });
    },
  });

  const out = await runTool("web_search", JSON.stringify({ query: "Tigres UANL" }));
  assert.match(out, /Noticias recientes/);
  assert.match(out, /Tigres gana en el Volcán \(ESPN\)/);
  assert.match(out, /Wikipedia \(es\)/);
  assert.match(out, /Club de fútbol de Nuevo León/);
});

test("webTools fetch_url blocks redirects to private IPs and clamps long pages", async () => {
  const runTool = createWebTools({
    lookupFn: async (host) => host === "internal.test"
      ? [{ address: "127.0.0.1", family: 4 }]
      : [{ address: "93.184.216.34", family: 4 }],
    fetchFn: async (input) => {
      const url = String(input);
      if (url.startsWith("https://redir.test")) {
        return new Response(null, { status: 302, headers: { Location: "http://internal.test/secret" } });
      }
      return new Response("<html><body><p>" + "A".repeat(5000) + "</p></body></html>", {
        status: 200,
        headers: { "Content-Type": "text/html" },
      });
    },
  });

  const blocked = await runTool("fetch_url", JSON.stringify({ url: "https://redir.test/start" }));
  assert.match(blocked, /IP privada o reservada no permitida/);

  const clamped = await runTool("fetch_url", JSON.stringify({ url: "https://ok.test/long" }));
  assert.match(clamped, /\[truncado\]$/);
  assert.ok(clamped.length < 3600);
});

test("ChatGateway executes web_search tool loop, streams SSE, and bills both rounds", dbOpts, async (t) => {
  const seenToolCalls: string[] = [];
  const f = await fixture(false, undefined, undefined, {
    webTools: async (name, rawArgs) => {
      seenToolCalls.push(name + ":" + rawArgs);
      return "Resultado web: Tigres jugó ayer.";
    },
  });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 1_000_000n);

  let round = 0;
  f.state.onChatCompletion = (body) => {
    round++;
    assert.equal(body.web_search, undefined);
    if (round === 1) {
      assert.equal(body.stream, false);
      assert.equal(Array.isArray(body.tools) && body.tools.length, 2);
      return Response.json({
        id: "chatcmpl-r1",
        object: "chat.completion",
        created: 0,
        model: body.model,
        choices: [{
          index: 0,
          message: {
            role: "assistant",
            content: null,
            tool_calls: [{
              id: "call_1",
              type: "function",
              function: { name: "web_search", arguments: JSON.stringify({ query: "Tigres UANL" }) },
            }],
          },
          finish_reason: "tool_calls",
        }],
        usage: { prompt_tokens: 150, completion_tokens: 40, total_tokens: 190 },
      });
    }
    const msgs = body.messages as Array<{ role: string; content?: string }>;
    assert.ok(msgs.some((m) => m.role === "tool" && m.content?.includes("Tigres jugó ayer.")));
    return undefined;
  };

  const response = await fetch(f.url + "/v1/chat/completions", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen3.6-35b-a3b",
      messages: [{ role: "user", content: "¿Qué pasó con Tigres?" }],
      stream: true,
      web_search: true,
    }),
  });
  assert.equal(response.status, 200);
  let text = "";
  for await (const frame of readSse(response.body!)) {
    if (frame.data === "[DONE]") break;
    const chunk = JSON.parse(frame.data) as { choices?: Array<{ delta?: { content?: string } }> };
    text += chunk.choices?.[0]?.delta?.content ?? "";
  }
  assert.equal(text, "Listo desde el gateway.");
  assert.equal(seenToolCalls.length, 1);
  assert.equal(f.state.calls, 2);

  const price = catalog(19_770_000n, 1_200_000n)[0]!.price;
  const r1 = quote(price, 150, 40, 19_770_000n, 1_200_000n).mxn;
  const r2 = quote(price, 220, 100, 19_770_000n, 1_200_000n).mxn;
  assert.equal((await user.snapshot()).balance_mxn, money(1_000_000n - r1 - r2));
});

test("ChatGateway with web_search returns 402 without calling upstream when balance is insufficient", dbOpts, async (t) => {
  const f = await fixture(false, undefined, undefined, {
    webTools: async () => "no debe correr",
  });
  t.after(f.close);
  const user = await f.session();
  await f.seed(user.id, 50_000n);
  const res = await fetch(f.url + "/v1/chat/completions", {
    method: "POST",
    headers: { ...user.headers, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: "qwen3.6-35b-a3b",
      messages: [{ role: "user", content: "Noticias hoy" }],
      stream: true,
      web_search: true,
    }),
  });
  assert.equal(res.status, 402);
  assert.equal(f.state.calls, 0);
});
