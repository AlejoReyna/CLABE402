import assert from "node:assert/strict";
import { test } from "node:test";
import {
  IMAGE_TRIM_PLACEHOLDER, IMAGE_TRIM_TARGET_BYTES, estimateContextTokens, trimOldImages, type HistoryMessage,
} from "../../chat/src/threads.js";

test("T11 estimación de contexto: prompt real + bytes/4 + 765 por imagen", () => {
  assert.equal(estimateContextTokens(10_000, "abcd", 0), 10_001);
  assert.equal(estimateContextTokens(10_000, "", 2), 10_000 + 2 * 765);
  assert.equal(estimateContextTokens(0, "áéíó", 0), 2); // 4 caracteres × 2 bytes UTF-8 / 4
});

const img = (n: number) => "data:image/png;base64," + "A".repeat(n);
const bytes = (messages: HistoryMessage[]) => new TextEncoder().encode(JSON.stringify(messages)).length;

const withImage = (text: string, n: number): HistoryMessage => ({
  role: "user",
  content: [{ type: "text", text }, { type: "image_url", image_url: { url: img(n) } }],
});

test("T10 sin exceso de tamaño no toca el historial", () => {
  const input = [withImage("hola", 1000), { role: "assistant", content: "ok" }];
  const { messages, trimmed } = trimOldImages(input);
  assert.equal(trimmed, 0);
  assert.deepEqual(messages, input);
});

test("T10 recorta las más viejas hasta bajar de 1.5 MB y protege el mensaje actual", () => {
  const input: HistoryMessage[] = [
    withImage("primera", 1_200_000),
    { role: "assistant", content: "a" },
    withImage("segunda", 1_200_000),
    { role: "assistant", content: "b" },
    withImage("actual", 1_200_000),
  ];
  assert.ok(bytes(input) > 2_500_000);
  const { messages, trimmed } = trimOldImages(input);
  assert.equal(trimmed, 2);
  assert.ok(bytes(messages) <= IMAGE_TRIM_TARGET_BYTES + 100_000, `quedó en ${bytes(messages)}`);
  assert.equal(messages[0]!.content, "primera\n" + IMAGE_TRIM_PLACEHOLDER);
  assert.match(String(messages[2]!.content), /Una imagen anterior se quitó/);
  const current = messages.at(-1)!;
  assert.ok(Array.isArray(current.content), "la imagen actual nunca se quita");
  assert.ok(current.content.some((p) => p.type === "image_url"));
  // El original no se muta.
  assert.ok(Array.isArray(input[0]!.content));
});

test("T10 una sola imagen vieja enorme: la reemplaza y conserva su texto", () => {
  const input: HistoryMessage[] = [withImage("mira esto", 2_600_000), { role: "user", content: "¿y ahora?" }];
  const { messages, trimmed } = trimOldImages(input);
  assert.equal(trimmed, 1);
  assert.equal(messages[0]!.content, "mira esto\n" + IMAGE_TRIM_PLACEHOLDER);
});
