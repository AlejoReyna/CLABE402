import assert from "node:assert/strict";
import { test } from "node:test";
import { signalsKnowledgeGap } from "../src/domain/knowledge-gap.js";

test("signalsKnowledgeGap: detecta vacío de conocimiento en español e inglés", () => {
  assert.equal(signalsKnowledgeGap("No dispongo de datos actuales del marcador."), true);
  assert.equal(signalsKnowledgeGap("Es posterior a mi entrenamiento, necesitaría buscar."), true);
  assert.equal(signalsKnowledgeGap("¿Quieres que busque en internet?"), true);
  assert.equal(signalsKnowledgeGap("I don't have current standings for 2026."), true);
  assert.equal(signalsKnowledgeGap("Cannot verify today's score without searching."), true);
});

test("signalsKnowledgeGap: no dispara en conocimiento general o código", () => {
  assert.equal(signalsKnowledgeGap("La recursión es cuando una función se llama a sí misma."), false);
  assert.equal(signalsKnowledgeGap("Aquí va un ejemplo en Python."), false);
  assert.equal(signalsKnowledgeGap(""), false);
});