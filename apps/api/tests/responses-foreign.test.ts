import assert from "node:assert/strict";
import { test } from "node:test";
import { createResponsesInput, toChatRequest } from "../src/domain/responses.js";

// A ChatGPT session forked onto Clabe402 (`codex fork <id> -p clabe402`) replays items vLLM never sees on
// its own: apply_patch as custom_tool_call, shell as local_shell_call, web search, compaction blobs.
test("history forked from a ChatGPT Codex session is accepted: foreign tool items map to function calls, the rest is dropped", () => {
  const body = {
    model: "qwen3.6-35b-a3b",
    instructions: "Eres Codex.",
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "Agrega tests" }] },
      { type: "reasoning", summary: [], encrypted_content: "gAAA" },
      { type: "custom_tool_call", call_id: "call_patch", name: "apply_patch", input: "*** Begin Patch\n*** End Patch" },
      { type: "custom_tool_call_output", call_id: "call_patch", output: "Done!" },
      { type: "local_shell_call", call_id: "call_sh", status: "completed", action: { type: "exec", command: ["ls"] } },
      { type: "local_shell_call_output", call_id: "call_sh", output: "utils.ts" },
      { type: "web_search_call", id: "ws_1", status: "completed", action: { type: "search", query: "x" } },
      { type: "compaction", encrypted_content: "gAAA" },
      { type: "function_call", call_id: "call_orphan", name: "shell", arguments: "{}" },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Listo." }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "Sigue" }] },
    ],
  };
  const parsed = createResponsesInput().safeParse(body);
  assert.ok(parsed.success, JSON.stringify(!parsed.success && parsed.error.issues));
  const chat = toChatRequest(parsed.data);
  assert.deepEqual(chat.messages.map((message) => message.role), ["system", "user", "assistant", "tool", "assistant", "tool", "assistant", "user"]);
  const calls = chat.messages.flatMap((message) => message.tool_calls ?? []);
  assert.deepEqual(calls.map((call) => call.function.name), ["apply_patch", "shell"]);
  assert.deepEqual(JSON.parse(calls[0]!.function.arguments), { input: "*** Begin Patch\n*** End Patch" });
  assert.ok(!calls.some((call) => call.id === "call_orphan"), "a call without its output is dropped");
});
