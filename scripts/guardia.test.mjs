#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { tmpdir } from "node:os";

const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (req.url === "/v1/gpu/status") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ state: "ready", checked_at: new Date().toISOString() }));
    return;
  }
  res.writeHead(404);
  res.end();
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;

const run = (args, env = {}) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ["scripts/guardia.mjs", ...args], {
    env: { ...process.env, GUARDIA_GATEWAY: origin, ...env },
    cwd: path.join(import.meta.dirname, ".."),
  });
  let out = "";
  child.stdout.on("data", (c) => { out += c; });
  child.on("close", (code) => resolve({ code, out }));
  child.on("error", reject);
});

const ok = await run([]);
assert.equal(ok.code, 0);
const parsed = JSON.parse(ok.out.trim());
assert.equal(parsed.health.ok, true);

const jurado = await run(["--strict"], { GUARDIA_PROFILE: "jurado" });
assert.equal(jurado.code, 0);

server.close();