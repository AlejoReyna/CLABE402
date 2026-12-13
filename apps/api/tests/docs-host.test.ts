import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { Hono } from "hono";
import { docsHostSite, isDocsHost } from "../src/http/docs-site.js";
import { inviteGate, robotsTxt } from "../src/http/gate.js";

const docsDist = fileURLToPath(new URL("../../docs/dist/", import.meta.url));

test("isDocsHost matches only the exact docs hostname", () => {
  assert.equal(isDocsHost("docs.clabe402.xyz"), true);
  assert.equal(isDocsHost("DOCS.CLABE402.XYZ:443"), true);
  assert.equal(isDocsHost("docs.clabe402.xyz."), true);
  assert.equal(isDocsHost("www.clabe402.xyz"), false);
  assert.equal(isDocsHost("clabe402.xyz"), false);
  assert.equal(isDocsHost("evil-docs.clabe402.xyz"), false);
  assert.equal(isDocsHost("docs.clabe402.xyz.evil.com"), false);
  assert.equal(isDocsHost(undefined), false);
  assert.equal(isDocsHost(""), false);
});

test("docsHostSite serves apps/docs/dist publicly before inviteGate and isolates gateway routes", async () => {
  const app = new Hono();
  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
  });
  app.use("*", docsHostSite(docsDist));
  app.use("*", inviteGate(async () => undefined));
  app.get("/robots.txt", (c) => c.text(robotsTxt));
  app.get("/v1/models", (c) => c.json({ ok: true }));
  app.get("/admin/", (c) => c.text("admin"));

  const assets = readdirSync(docsDist + "assets");
  const jsAsset = assets.find((f) => f.endsWith(".js"));
  assert.ok(jsAsset, "Expected built JS asset in apps/docs/dist/assets");

  // 1) Root on docs.clabe402.xyz serves HTML publicly without noindex header
  const homeRes = await app.request("http://docs.clabe402.xyz/", { headers: { Host: "docs.clabe402.xyz" } });
  assert.equal(homeRes.status, 200);
  assert.match(homeRes.headers.get("content-type") ?? "", /text\/html/i);
  assert.equal(homeRes.headers.get("cache-control"), "public, max-age=0, must-revalidate");
  assert.equal(homeRes.headers.get("x-robots-tag"), null);
  assert.equal(homeRes.headers.get("x-content-type-options"), "nosniff");
  const html = await homeRes.text();
  assert.match(html, /Documentación · Clabe402/);

  // 2) Favicon and hashed asset serve with expected Cache-Control
  const favRes = await app.request("http://docs.clabe402.xyz/favicon.png", { headers: { Host: "docs.clabe402.xyz" } });
  assert.equal(favRes.status, 200);
  assert.equal(favRes.headers.get("cache-control"), "public, max-age=86400");

  const assetRes = await app.request(`http://docs.clabe402.xyz/assets/${jsAsset}`, { headers: { Host: "docs.clabe402.xyz" } });
  assert.equal(assetRes.status, 200);
  assert.equal(assetRes.headers.get("cache-control"), "public, max-age=31536000, immutable");

  // 3) robots.txt allows indexing on docs host, stays Disallow on www host
  const docsRobots = await app.request("http://docs.clabe402.xyz/robots.txt", { headers: { Host: "docs.clabe402.xyz" } });
  assert.equal(docsRobots.status, 200);
  assert.match(await docsRobots.text(), /Allow: \//);

  const wwwRobots = await app.request("http://www.clabe402.xyz/robots.txt", { headers: { Host: "www.clabe402.xyz" } });
  assert.equal(wwwRobots.status, 200);
  assert.match(await wwwRobots.text(), /Disallow: \//);

  // 4) Gateway/admin/unknown/traversal paths on docs host return 404 (never fall through)
  for (const path of ["/v1/models", "/admin/", "/assets/nonexistent.js", "/assets/%2e%2e/package.json", "/assets/..foo.js", "/no-existe"]) {
    const res = await app.request(`http://docs.clabe402.xyz${path}`, { headers: { Host: "docs.clabe402.xyz" } });
    assert.equal(res.status, 404, `Expected 404 on docs host for ${path}, got ${res.status}`);
  }

  // 5) Mutating methods on docs host are rejected with 405
  const postRes = await app.request("http://docs.clabe402.xyz/v1/chat/completions", {
    method: "POST",
    headers: { Host: "docs.clabe402.xyz", "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get("allow"), "GET, HEAD");

  // 6) Main host still goes through inviteGate as usual
  assert.equal(wwwRobots.headers.get("x-robots-tag"), "noindex, nofollow");
  const wwwModels = await app.request("http://www.clabe402.xyz/v1/models", { headers: { Host: "www.clabe402.xyz" } });
  assert.equal(wwwModels.status, 401);
  const wwwErr = (await wwwModels.json()) as { error?: { code?: string } };
  assert.equal(wwwErr.error?.code, "invite_required");
});
