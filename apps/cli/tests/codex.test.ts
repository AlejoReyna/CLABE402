import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fitsWindow, handoffPrompt, lastSession, parseRollout, profileToml, writeProfile } from "../src/codex.js";

const line = (type: string, payload: unknown) => JSON.stringify({ timestamp: "2026-12-10T04:29:39.718Z", type, payload });
const rollout = (cwd: string, extra: string[] = []) => [
  line("session_meta", { id: "01a25e36-cded-7e20-9736-ccb59baa16fa", cwd, model_provider: "openai" }),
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
  assert.equal(parsed.provider, "openai"); // seguir forks (not resumes) sessions from another provider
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

  const written = await writeProfile("https://gw.example", "modelo-de-prueba", 32768);
  assert.equal(written.changed, true);
  assert.equal(await readFile(written.path, "utf8"), profileToml("https://gw.example", "modelo-de-prueba", 32768));
  assert.equal((await writeProfile("https://gw.example", "modelo-de-prueba", 32768)).changed, false, "idempotent");
  assert.match(profileToml("https://gw.example", "m", 16384), /model = "m"/);
  assert.match(profileToml("https://gw.example", "m", 16384), /base_url = "https:\/\/gw\.example\/v1"\nenv_key = "CLABE402_API_KEY"\nwire_api = "responses"/);
});

test("Claude Code: transcript parsing, project folder and the env that points it at the gateway", async () => {
  const { parseClaudeTranscript, projectDir, claudeEnv } = await import("../src/claude.js");
  const raw = [
    { type: "user", sessionId: "s1", cwd: "/repo", message: { role: "user", content: "arregla el test" } },
    { type: "user", sessionId: "s1", cwd: "/repo", isMeta: true, message: { role: "user", content: "<command-name>/x</command-name>" } },
    { type: "assistant", sessionId: "s1", message: { content: [{ type: "text", text: "Voy." }, { type: "tool_use", name: "Bash", input: { command: "pnpm test" } }] } },
    { type: "user", sessionId: "s1", message: { content: [{ type: "tool_result", tool_use_id: "t", content: "1 failing" }] } },
    { type: "assistant", sessionId: "s1", isSidechain: true, message: { content: [{ type: "text", text: "subagente" }] } },
  ].map((line) => JSON.stringify(line)).join("\n");
  const parsed = parseClaudeTranscript(raw);
  assert.equal(parsed.id, "s1");
  assert.deepEqual(parsed.items.map((item) => item.kind), ["user", "assistant", "tool", "output"]);
  assert.match(projectDir("/Users/a/my.repo"), /projects[/\\]-Users-a-my-repo$/);
  process.env.ANTHROPIC_API_KEY = "sk-ant-should-not-leak";
  process.env.CLAUDE_CODE_USE_BEDROCK = "1";
  const env = claudeEnv("https://gw.example", "sk-refill-x", 16384, "modelo-del-catalogo", 2048);
  assert.equal(env.ANTHROPIC_BASE_URL, "https://gw.example");
  assert.equal(env.ANTHROPIC_AUTH_TOKEN, "sk-refill-x");
  assert.equal(env.ANTHROPIC_DEFAULT_HAIKU_MODEL, "modelo-del-catalogo");
  assert.equal(env.CLAUDE_CODE_MAX_OUTPUT_TOKENS, "2048");
  assert.equal(env.CLAUDE_CODE_USE_BEDROCK, undefined);
  assert.equal(process.env.CLAUDE_CODE_USE_BEDROCK, "1", "the parent environment is not changed");
  delete process.env.CLAUDE_CODE_USE_BEDROCK;
  assert.equal(env.CLAUDE_CODE_MAX_CONTEXT_TOKENS, "16384");
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
});
