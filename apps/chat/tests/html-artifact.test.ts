// Run: pnpm --filter api exec tsx --test ../chat/tests/html-artifact.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HTML_ARTIFACT_SANDBOX,
  isFullHtmlDocument,
  isHtmlPreviewLang,
  prepareHtmlSrcdoc,
} from "../src/html-artifact.js";

test("isHtmlPreviewLang recognizes html aliases", () => {
  assert.ok(isHtmlPreviewLang("html"));
  assert.ok(isHtmlPreviewLang("HTML"));
  assert.ok(isHtmlPreviewLang("htm"));
  assert.ok(isHtmlPreviewLang("html preview"));
  assert.ok(!isHtmlPreviewLang("python"));
  assert.ok(!isHtmlPreviewLang(""));
});

test("prepareHtmlSrcdoc wraps fragments and keeps full documents", () => {
  const fragment = prepareHtmlSrcdoc("<p>Hola</p>");
  assert.match(fragment, /<body>\s*<p>Hola<\/p>/);
  assert.ok(isFullHtmlDocument(fragment));

  const doc = "<!DOCTYPE html><html><body><h1>x</h1></body></html>";
  assert.equal(prepareHtmlSrcdoc(doc), doc);
});

test("sandbox disallows same-origin", () => {
  assert.ok(HTML_ARTIFACT_SANDBOX.includes("allow-scripts"));
  assert.ok(!HTML_ARTIFACT_SANDBOX.includes("allow-same-origin"));
});