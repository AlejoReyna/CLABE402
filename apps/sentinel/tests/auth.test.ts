import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../src/config.js";
import { isAuthorized } from "../src/telegram/auth.js";

test("rechaza no autorizados", () => {
  const s = loadConfig({ TELEGRAM_ALLOW_USER_IDS: "42", SENTINEL_MOCK: "1" });
  const ok = isAuthorized(s, { from: { id: 42 }, chat: { id: 1 } } as never);
  const bad = isAuthorized(s, { from: { id: 99 }, chat: { id: 1 } } as never);
  assert.equal(ok, true);
  assert.equal(bad, false);
});