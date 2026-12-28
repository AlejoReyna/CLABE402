import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { isHispanicIp } from "../src/domain/hispanic-ip.js";
import { landingLanguage, languageCookie, mountLanding } from "../src/http/landing.js";
import { translateHome } from "../../ui/src/landing/home-en.js";

// Well-known addresses outside them: public resolvers, the Brazilian registry and a German news site.
const others = ["8.8.8.8", "200.160.2.3", "193.99.144.80", "2001:4860:4860::8888", "2a02:2e0:3fe:1001:302::"];

test("the IP table tells Spanish-speaking countries from the rest", () => {
  for (const ip of ["132.248.10.2", "148.234.5.1", "80.58.61.250", "200.45.191.35"]) assert.equal(isHispanicIp(ip), true, ip);
  for (const ip of others) assert.equal(isHispanicIp(ip), false, ip);
  assert.equal(isHispanicIp("::ffff:132.248.10.2"), true, "IPv4 written as IPv6");
  for (const ip of ["", "unknown", "0.0.0.0", "255.255.255.255", "::", "ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff"]) {
    assert.equal(isHispanicIp(ip), false, ip);
  }
});

test("the landing opens in Spanish in Spanish-speaking countries and in English elsewhere", () => {
  assert.equal(landingLanguage(undefined, "132.248.10.2"), "es");
  assert.equal(landingLanguage(undefined, "8.8.8.8"), "en");
  assert.equal(landingLanguage(undefined, "10.0.0.4, 8.8.8.8, 172.26.0.1"), "en", "the first public address counts");
  for (const unknown of [undefined, "", "unknown", "127.0.0.1", "::1", "192.168.1.20"]) {
    assert.equal(landingLanguage(undefined, unknown), "es", String(unknown));
  }
  assert.equal(landingLanguage("en", "132.248.10.2"), "en", "the visitor's choice wins");
  assert.equal(landingLanguage("es", "8.8.8.8"), "es", "the visitor's choice wins");
  assert.equal(landingLanguage("fr", "8.8.8.8"), "en", "an unknown choice is ignored");
});

test("/ and /portada serve the page in the visitor's language and remember a choice", async () => {
  const dist = await mkdtemp(join(tmpdir(), "clabe402-landing-"));
  try {
    await writeFile(join(dist, "home.html"), "<p>hola</p>");
    await writeFile(join(dist, "home.en.html"), "<p>hello</p>");
    const app = new Hono();
    mountLanding(app, dist + "/");
    const open = async (path: string, ip: string, cookie?: string) => {
      const response = await app.request(path, { headers: { "X-Forwarded-For": ip, ...(cookie ? { Cookie: cookie } : {}) } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("Content-Type")!, /^text\/html/);
      assert.equal(response.headers.get("Cache-Control"), "private, no-cache");
      return { text: await response.text(), cookie: response.headers.get("Set-Cookie") };
    };
    for (const path of ["/", "/portada"]) {
      assert.deepEqual(await open(path, "132.248.10.2"), { text: "<p>hola</p>", cookie: null });
      assert.deepEqual(await open(path, "8.8.8.8"), { text: "<p>hello</p>", cookie: null });
    }
    const picked = await open("/?lang=es", "8.8.8.8");
    assert.equal(picked.text, "<p>hola</p>");
    assert.match(picked.cookie!, new RegExp(`^${languageCookie}=es; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax$`));
    assert.equal((await open("/", "8.8.8.8", languageCookie + "=es")).text, "<p>hola</p>");
    assert.equal((await open("/?lang=en", "132.248.10.2", languageCookie + "=es")).text, "<p>hello</p>");
    assert.deepEqual(await open("/?lang=fr", "132.248.10.2"), { text: "<p>hola</p>", cookie: null });
  } finally {
    await rm(dist, { recursive: true, force: true });
  }
});

test("the English landing translates every text and keeps the markup", async () => {
  const spanish = await readFile(fileURLToPath(new URL("../../ui/home.html", import.meta.url)), "utf8");
  const english = translateHome(spanish);
  assert.match(english, /<html lang="en"/);
  assert.match(english, /<title>Clabe402 — Artificial intelligence in Mexican pesos<\/title>/);
  const ids = (html: string) => [...html.matchAll(/\b(?:id|href|class|data-[\w-]+)="[^"]*"/g)].map((match) => match[0]);
  assert.deepEqual(ids(english), ids(spanish), "ids, links and classes stay the same");
  // Names, places and the link to the Spanish page are the only Spanish left on screen.
  const visible = english.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>/g, "").replace(/<[^>]+>/g, " ");
  const left = visible.replace(/Felipe de Jesús Jasso|Hackatón México 2026/g, "");
  assert.deepEqual(left.match(/\S*[áéíóúñ¿¡]\S*/gi), null);
  assert.throws(() => translateHome(spanish.replace("Ir al chat web", "Texto nuevo")), /Texto nuevo/);
});
