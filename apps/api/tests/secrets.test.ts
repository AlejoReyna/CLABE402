import assert from "node:assert/strict";
import { test } from "node:test";
import { redactSecrets } from "../src/domain/secrets.js";
import { executeServerTool } from "../src/domain/web-tools.js";
import type { WebSearchProvider } from "../src/ports/services.js";

const cases: Array<[string, string]> = [
  ["sk-OpenAIkey1234567890", "llave sk-OpenAIkey1234567890 fin"],
  ["sk_abcdefghijklmnopqrst", "valor sk_abcdefghijklmnopqrst x"],
  ["AKIAIOSFODNN7EXAMPLE", "aws AKIAIOSFODNN7EXAMPLE listo"],
  ["ASIAIOSFODNN7EXAMPLE", "aws ASIAIOSFODNN7EXAMPLE listo"],
  ["ghp_1234567890abcdefghij", "tok ghp_1234567890abcdefghij x"],
  ["gho_1234567890abcdefghij", "tok gho_1234567890abcdefghij x"],
  ["ghu_1234567890abcdefghij", "tok ghu_1234567890abcdefghij x"],
  ["ghs_1234567890abcdefghij", "tok ghs_1234567890abcdefghij x"],
  ["ghr_1234567890abcdefghij", "tok ghr_1234567890abcdefghij x"],
  ["github_pat_11ABCDEFG0aBcDeFgHiJkLmNoPqRsTuVwXyZ", "tok github_pat_11ABCDEFG0aBcDeFgHiJkLmNoPqRsTuVwXyZ x"],
  ["glpat-abcdefgh12345678", "tok glpat-abcdefgh12345678 x"],
  ["xoxa-1234567890-abcdefghij", "tok xoxa-1234567890-abcdefghij x"],
  ["xoxb-1234567890-abcdefghij", "tok xoxb-1234567890-abcdefghij x"],
  ["xoxp-1234567890-abcdefghij", "tok xoxp-1234567890-abcdefghij x"],
  ["xapp-1-A0ABC-1234567890-abcdef", "tok xapp-1-A0ABC-1234567890-abcdef x"],
  ["AIzaSyA1234567890abcdefghijklmnopqrstuv", "g AIzaSyA1234567890abcdefghijklmnopqrstuv x"],
  ["whsec_abcdefghijklmnopqrstuvwx", "hook whsec_abcdefghijklmnopqrstuvwx x"],
];

test("redactSecrets cubre un caso positivo por patrón", () => {
  for (const [secret, text] of cases) {
    const out = redactSecrets(text);
    assert.ok(out.includes("[secreto oculto]"), secret);
    assert.ok(!out.includes(secret), secret + " quedó visible");
  }
});

test("redactSecrets no toca falsos positivos", () => {
  for (const text of ["task-runner", "disk-usage", "risk-assessment", "task-12345678", "el disk- lo usa task-"]) {
    assert.equal(redactSecrets(text), text, text);
  }
});

test("redactSecrets PEM multilínea completo", () => {
  const pem = [
    "antes -----BEGIN RSA PRIVATE KEY-----",
    "MIIEowIBAAKCAQEA1234567890",
    "ABCDEFGHijklmnopqrstuv",
    "-----END RSA PRIVATE KEY----- después",
  ].join("\n");
  const out = redactSecrets(pem);
  assert.ok(out.includes("[secreto oculto]"));
  assert.ok(!out.includes("MIIEowIBAAKCAQEA1234567890"));
  assert.ok(out.startsWith("antes ") && out.endsWith(" después"));
});

test("el resultado de una herramienta web llega redactado al modelo", async () => {
  const provider: WebSearchProvider = {
    async search() {
      return [{ title: "Página", url: "https://example.com", snippet: "usa sk-1234567890abcdefgh para entrar" }];
    },
    async fetch() { return { url: "https://example.com", text: "x" }; },
  };
  const out = await executeServerTool(provider, "web_search", JSON.stringify({ query: "q" }));
  assert.ok(out.includes("[secreto oculto]"));
  assert.ok(!out.includes("sk-1234567890abcdefgh"));
});
