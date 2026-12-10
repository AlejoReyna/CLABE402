import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fitsWindow, handoffPrompt, lastSession, parseRollout, profileToml, writeProfile } from "../src/codex.js";

const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: "2026-12-10T04:29:39.718Z", type, payload });
const rollout = (cwd: string, extra: string[] = []) => [
  line("session_meta", { id: "01a25e36-cded-7e20-9736-ccb59baa16fa", cwd }),
  line("response_item", { type: "message", role: "developer", content: [{ type: "input_text", text: "<permissions>no</permissions>" }] }),
  line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] }),
  line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "Agrega tests a utils.ts" }] }),
  line("response_item", { type: "function_call", name: "exec_command", arguments: "{\"cmd\":\"pnpm test\"}", call_id: "c1" }),
  line("response_item", { type: "function_call_output", call_id: "c1", output: "1 failing" }),
  line("response_item", { type: "reasoning", encrypted_content: "gAAAA" }),
  line("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Falta arreglar sum()." }] }),
  ...extra,
].join("\n");

test("parseRollout keeps the asks, the tool steps and answers, not Codex's injected context", () => {
  const parsed = parseRollout(rollout("/repo"));
  assert.equal(parsed.cwd, "/repo");
  assert.deepEqual(parsed.items.map((item) => item.kind), ["user", "tool", "output", "assistant"]);
  assert.equal(parsed.items[0]!.text, "Agrega tests a utils.ts");
});

test("handoffPrompt carries the task, the last steps and the last answer within budget", () => {
  const long = line("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "y".repeat(20_000) }] });
  const session = { path: "x", ...parseRollout(rollout("/repo", [long])) };
  const prompt = handoffPrompt(session, 6_000);
  assert.ok(prompt.length <= 6_000);
  assert.match(prompt, /Agrega tests a utils\.ts/);
  assert.match(prompt, /exec_command/);
  assert.match(prompt, /Falta arreglar sum\(\)/);
  assert.match(prompt, /git status/);
  assert.equal(fitsWindow(session).fits, false);
  assert.equal(fitsWindow({ path: "x", ...parseRollout(rollout("/repo")) }).fits, true);
});

test("lastSession picks the newest rollout of this folder, like codex resume --last", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-home-"));
  process.env.CODEX_HOME = home;
  const day = join(home, "sessions", "2026", "12", "10");
  await mkdir(day, { recursive: true });
  await writeFile(join(day, "rollout-a.jsonl"), rollout("/repo"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await writeFile(join(day, "rollout-b.jsonl"), rollout("/otro"));
  const session = await lastSession("/repo");
  assert.equal(session?.path, join(day, "rollout-a.jsonl"));
  assert.equal(await lastSession("/nada"), null);

  const written = await writeProfile("https://gw.example");
  assert.equal(await readFile(written.path, "utf8"), profileToml("https://gw.example"));
  assert.match(profileToml("https://gw.example"), /base_url = "https:\/\/gw\.example\/v1"\nenv_key = "CLABE402_API_KEY"\nwire_api = "responses"/);
});
