import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canSend, isAuthorized, isExploring, parseServerAccess, resolveAccess, roundExhausted, staleModelChoice, voucherError,
} from "../../chat/src/access.js";
import type { ServerAccess } from "../../chat/src/access.js";

// The chat's access states (apps/chat/src/access.ts). They only name what GET /v1/account/access answered; the
// gateway's own checks on every /v1 route are what authorize (see public-chat.test.ts).

const server = (state: ServerAccess["state"], extra: Partial<ServerAccess> = {}): ServerAccess => ({
  state, balance_mxn: "20.000000", trial: null, can_chat: state === "active",
  can_topup: ["active", "insufficient_balance", "expired"].includes(state), ...extra,
});

test("no key, a refused key or a $0.01 payment that won nothing: exploration", () => {
  assert.equal(resolveAccess({ server: null }), "EXPLORATION");
  assert.equal(resolveAccess({ server: server("not_granted") }), "EXPLORATION");
  assert.ok(isExploring("EXPLORATION"));
  assert.ok(!isAuthorized("EXPLORATION"));
  assert.ok(!canSend("EXPLORATION"));
});

test("redeeming, or a $0.01 payment waiting for its webhook: activating, and nothing is enabled yet", () => {
  assert.equal(resolveAccess({ server: null, redeeming: true }), "ACTIVATING");
  assert.equal(resolveAccess({ server: server("pending") }), "ACTIVATING");
  assert.ok(isExploring("ACTIVATING"));
  assert.ok(!isAuthorized("ACTIVATING"));
  assert.ok(!canSend("ACTIVATING"));
});

test("active, without balance, expired and unavailable", () => {
  assert.equal(resolveAccess({ server: server("active") }), "ACTIVE");
  assert.equal(resolveAccess({ server: server("insufficient_balance") }), "INSUFFICIENT_BALANCE");
  assert.equal(resolveAccess({ server: server("expired") }), "EXPIRED");
  assert.equal(resolveAccess({ server: server("active"), modelAvailable: false }), "UNAVAILABLE");
  assert.ok(canSend("ACTIVE"));
  // Without balance a message still goes: the gateway answers 402 with its own CoDi charge.
  assert.ok(canSend("INSUFFICIENT_BALANCE"));
  assert.ok(!canSend("EXPIRED"));
  assert.ok(!canSend("UNAVAILABLE"));
  for (const state of ["ACTIVE", "INSUFFICIENT_BALANCE", "EXPIRED", "UNAVAILABLE"] as const) {
    assert.ok(isAuthorized(state), state);
    assert.ok(!isExploring(state), state);
  }
});

test("a malformed or unknown answer is no access", () => {
  assert.equal(parseServerAccess(null), null);
  assert.equal(parseServerAccess({ state: "admin", balance_mxn: "999" }), null);
  assert.equal(parseServerAccess({ state: "active" }), null);
  const parsed = parseServerAccess({ state: "active", balance_mxn: "1.00", can_chat: "yes", can_topup: 1 });
  assert.deepEqual(parsed, { state: "active", balance_mxn: "1.00", trial: null, can_chat: false, can_topup: false });
});

test("a model kept from an older catalog is dropped; the current one is kept", () => {
  const visible = [{ id: "gemma-4-26b", available: true }];
  assert.equal(staleModelChoice("qwen3.6-35b-a3b-pro", visible), true);
  assert.equal(staleModelChoice("1", visible), true);
  assert.equal(staleModelChoice("gemma-4-26b", visible), false);
  assert.equal(staleModelChoice("", visible), false);
  assert.equal(staleModelChoice("gemma-4-26b", [{ id: "gemma-4-26b", available: false }]), true);
  // Without a catalog (offline) nothing is cleared.
  assert.equal(staleModelChoice("qwen3.6-35b-a3b-pro", []), false);
});

test("the round is over only when all three cards are taken", () => {
  assert.equal(roundExhausted(null), false);
  assert.equal(roundExhausted({ slots_taken: { voucher: true, qr: true, push: false } }), false);
  assert.equal(roundExhausted({ slots_taken: { voucher: true, qr: true, push: true } }), true);
});

test("voucher errors in Mexican Spanish, without HTTP codes", () => {
  const cases: [unknown, RegExp][] = [
    [{ status: 404, code: "voucher_not_found" }, /no existe/],
    [{ status: 410, code: "voucher_exhausted" }, /ya se usó/],
    [{ status: 410, code: "voucher_expired" }, /venció/],
    [{ status: 403, code: "voucher_paused" }, /pausado/],
    [{ status: 409, code: "promo_already_redeemed" }, /ya usó su acceso/],
    [{ status: 410, code: "promo_slot_taken" }, /Puedes seguir explorando/],
    [{ status: 429, code: "voucher_ip_limit" }, /Esta red/],
    [{ status: 429 }, /Demasiados intentos/],
    [{ status: 503 }, /no respondió/],
    [new TypeError("Failed to fetch"), /Sin conexión/],
  ];
  for (const [error, message] of cases) {
    const text = voucherError(error);
    assert.match(text, message, JSON.stringify(error));
    assert.doesNotMatch(text, /\b[45]\d\d\b|HTTP|undefined/, text);
  }
});
