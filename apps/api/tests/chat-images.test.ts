import assert from "node:assert/strict";
import { test } from "node:test";
import {
  IMAGE_TRIM_PLACEHOLDER, IMAGE_TRIM_TARGET_BYTES, cleanGeneratedTitle, estimateContextTokens,
  fallbackTitle, trimOldImages, type HistoryMessage,
} from "../../chat/src/threads.js";

test("T9 título de respaldo: primeras 6 palabras; limpieza del título generado", () => {
  assert.equal(fallbackTitle("¿Cómo está el clima hoy en la Ciudad de México?"), "¿Cómo está el clima hoy en");
  assert.equal(fallbackTitle("  hola   mundo  "), "hola mundo");
  assert.equal(fallbackTitle(""), "Hilo nuevo");
  assert.equal(cleanGeneratedTitle('"Clima en CDMX hoy"\n'), "Clima en CDMX hoy");
  assert.equal(cleanGeneratedTitle("  «Una   mañana   tranquila» "), "Una mañana tranquila");
});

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

test("fitHistory keeps the newest messages within the character budget and starts on a user turn", async () => {
  const { fitHistory } = await import("../../chat/src/threads.js");
  const msgs = [
    { role: "user", text: "a".repeat(10) },
    { role: "assistant", text: "b".repeat(50) },
    { role: "user", text: "c".repeat(10) },
    { role: "assistant", text: "d".repeat(30) },
    { role: "user", text: "e".repeat(10) },
  ];
  assert.deepEqual(fitHistory(msgs, 1000).map((m) => m.text[0]), ["a", "b", "c", "d", "e"]);
  // 10 + 30 + 10 = 50 fits; adding the 50-char reply would pass 60, so the window starts at "c".
  assert.deepEqual(fitHistory(msgs, 60).map((m) => m.text[0]), ["c", "d", "e"]);
  // Budget fits "d" + "e" only: a reply must not lead, so it is dropped too.
  assert.deepEqual(fitHistory(msgs, 45).map((m) => m.text[0]), ["e"]);
  // The newest message always goes, even alone over the budget.
  assert.deepEqual(fitHistory(msgs, 1).map((m) => m.text[0]), ["e"]);
});
