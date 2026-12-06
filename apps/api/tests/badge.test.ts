import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { renderFundBadge } from "../src/domain/badge.js";
import { createApp } from "../src/http/app.js";
import { fixture } from "./fixture.js";

const handle = "Dev_42";
const firstIp = "192.0.2.4";
const secondIp = "192.0.2.5";
const scopeFor = (ip: string) => "badge:ip:" + createHash("sha256").update(ip).digest("hex").slice(0, 16);

function fakeApp() {
  const hits = new Map<string, number>();
  const store = {
    async accountForHandle(candidate: string) {
      return candidate === handle ? "account-id" : undefined;
    },
    async rate(scope: string, maximum: number, seconds: number) {
      assert.equal(maximum, 60);
      assert.equal(seconds, 60);
      const count = (hits.get(scope) ?? 0) + 1;
      hits.set(scope, count);
      return count <= maximum;
    },
  };
  type Deps = Parameters<typeof createApp>[0];
  const app = createApp({
    store: store as Deps["store"],
    charges: {} as Deps["charges"],
    chat: {} as Deps["chat"],
    webhook: {} as Deps["webhook"],
    models: [],
  });
  return { app, hits };
}

function badgeDimensions(svg: string) {
  const total = Number(svg.match(/viewBox="0 0 (\d+) \d+"/)?.[1]);
  const left = Number(svg.match(/<rect width="(\d+)" height="\d+" fill="#0f172a"/)?.[1]);
  const right = Number(svg.match(/<rect x="\d+" width="(\d+)" height="\d+" fill="#10b981"/)?.[1]);
  assert.ok(left > 0 && right > 0);
  assert.equal(total, left + right);
  return { total, left, right };
}

test("renderFundBadge measures the two labels and escapes XML text", () => {
  const short = renderFundBadge("dev");
  const long = renderFundBadge("w".repeat(32));
  assert.match(short, /^<svg\b/);
  assert.match(short, /@dev · RefillMX/);
  assert.match(short, /CoDi · 0% comisión/);
  const small = badgeDimensions(short);
  const large = badgeDimensions(long);
  assert.ok(large.left > small.left && large.total > small.total);
  assert.equal(large.right, small.right);

  const escaped = renderFundBadge(`&<script>"'</script>`);
  assert.match(escaped, /&amp;&lt;script&gt;&quot;&apos;&lt;\/script&gt;/);
  assert.doesNotMatch(escaped, /<script\b|donativo|donación/i);
});

test("GET /badge serves a cacheable SVG for an existing account", async () => {
  const { app } = fakeApp();
  const response = await app.request("/badge/" + handle + ".svg", {
    headers: { Origin: "tauri://localhost" },
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "image/svg+xml; charset=utf-8");
  assert.equal(response.headers.get("Cache-Control"), "public, max-age=300");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
  const svg = await response.text();
  assert.ok(svg.includes("@" + handle + " · RefillMX"));
  assert.doesNotMatch(svg, /<script\b|donativo|donación/i);
});

test("GET /badge rejects unknown handles, invalid handles and non-SVG files", async () => {
  const { app } = fakeApp();
  const missing = await app.request("/badge/unknown.svg");
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, "handle_not_found");
  assert.equal((await app.request("/badge/" + handle + ".png")).status, 404);

  for (const invalid of ["a", "with%20space", "dev%21", "%3Cscript%3E", "dev%0A", "@dev", "x".repeat(33)]) {
    const response = await app.request("/badge/" + invalid + ".svg");
    assert.equal(response.status, 400, invalid);
    assert.equal((await response.json()).error.code, "invalid_handle");
  }
});

test("GET /badge limits each hashed IP to 60 requests", async () => {
  const { app, hits } = fakeApp();
  const get = (ip: string) => app.request("/badge/" + handle + ".svg", {
    headers: { "X-Forwarded-For": ip },
  });
  for (let count = 0; count < 60; count++) {
    assert.equal((await get(firstIp)).status, 200);
  }
  const blocked = await get(firstIp);
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).error.code, "rate_limit");
  assert.equal((await get(secondIp)).status, 200);
  assert.deepEqual(hits, new Map([[scopeFor(firstIp), 61], [scopeFor(secondIp), 1]]));
});

test("GET /badge looks up real accounts and persists IP rate limits in Postgres",
  { skip: !process.env.TEST_DATABASE_URL }, async (t) => {
    const f = await fixture();
    t.after(f.close);
    const session = await f.session();
    const ip = "2001:db8::" + randomBytes(8).toString("hex").match(/.{4}/g)!.join(":");
    const get = (file: string) => fetch(f.url + "/badge/" + file, {
      headers: { "X-Forwarded-For": ip, Origin: "tauri://localhost" },
    });
    const badge = await get(session.handle + ".svg");
    assert.equal(badge.status, 200);
    assert.equal(badge.headers.get("Access-Control-Allow-Origin"), "*");
    assert.ok((await badge.text()).includes("@" + session.handle));
    assert.equal((await get("missing-" + randomBytes(6).toString("hex") + ".svg")).status, 404);
    assert.equal((await get("%3Cscript%3E.svg")).status, 400);
    const { rows } = await f.store.pool.query<{ hits: number }>(
      "SELECT hits FROM rate_limits WHERE scope = $1", [scopeFor(ip)],
    );
    assert.equal(rows.reduce((total, row) => total + row.hits, 0), 2);
  });
