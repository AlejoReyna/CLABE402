import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

// The landing (/) sends voucher links already shared as /#CODE to /acceso#CODE, but must keep its own section
// anchors (/#proposito, /#instalar, …) on the landing.
test("the landing redirects shared voucher links to /acceso and keeps its own anchors", async () => {
  const html = await readFile(fileURLToPath(new URL("../../ui/home.html", import.meta.url)), "utf8");
  const script = html.match(/<script>(try\{var h=decodeURIComponent\(location\.hash[^<]*)<\/script>/)?.[1];
  assert.ok(script, "the redirect runs first, in the head");
  const target = (hash: string) => {
    let to: string | undefined;
    new Function("location", script)({ hash, replace: (url: string) => { to = url; } });
    return to;
  };
  for (const code of ["CLBE-19AZ-W4RT", "RFL-AB12-CD34-EF56", "CL402-LINKEDIN", "CLBE19AZW4RT"]) {
    assert.equal(target("#" + code), "/acceso#" + code, code);
  }
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1]!);
  assert.ok(ids.includes("pesos-a-tokens") && ids.includes("como-instalar"));
  for (const id of ids) assert.equal(target("#" + id), undefined, id);
  assert.equal(target(""), undefined);
  assert.equal(target("#%E0%A4%A"), undefined, "a malformed hash is ignored");
});
