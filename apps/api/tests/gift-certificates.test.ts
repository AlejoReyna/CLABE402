import assert from "node:assert/strict";
import { test } from "node:test";
import type { InvokeCommand } from "@aws-sdk/client-lambda";
import { LambdaGiftEmailAdapter } from "../src/adapters/lambda-gift-email.js";
import { GiftCertificates } from "../src/application/gifts.js";
import type { GiftEmailNotifier, GiftEmailPayload, GiftLedger } from "../src/ports/services.js";

test("GiftCertificates skips Lambda email trigger when available balance is insufficient", async () => {
  const sent: GiftEmailPayload[] = [];
  const ledger: GiftLedger = {
    async ensureCodiGiftRecipient() {
      return { ok: false, reason: "handle_not_found" };
    },
    async issueGiftFromBalance() {
      return { ok: false, reason: "insufficient_balance", balance: 5_000_000n };
    },
  };
  const notifier: GiftEmailNotifier = {
    async sendGiftCertificate(payload) {
      sent.push(payload);
      return true;
    },
  };

  const gifts = new GiftCertificates(ledger, notifier, "https://refillmx.app");
  const outcome = await gifts.sendFromBalance("acc-1", {
    recipient_email: "dev@example.com",
    amount_mxn: 20,
    note: "Para el PR",
  });

  assert.deepEqual(outcome, {
    ok: false,
    reason: "insufficient_balance",
    balance_mxn: "5.000000",
  });
  assert.equal(sent.length, 0);
});

test("GiftCertificates triggers Lambda email notifier once balance check succeeds", async () => {
  const sent: GiftEmailPayload[] = [];
  const ledger: GiftLedger = {
    async ensureCodiGiftRecipient() {
      return { ok: false, reason: "handle_not_found" };
    },
    async issueGiftFromBalance(_account, input) {
      return {
        ok: true,
        senderHandle: "alexis-dev",
        balance: 30_000_000n,
        recipientHandle: input.recipientHandle,
      };
    },
  };
  const notifier: GiftEmailNotifier = {
    async sendGiftCertificate(payload) {
      sent.push(payload);
      return true;
    },
  };

  const gifts = new GiftCertificates(ledger, notifier, "https://refillmx.app");
  const outcome = await gifts.sendFromBalance("acc-1", {
    recipient_email: "dev@example.com",
    recipient_handle: "ada-dev",
    amount_mxn: 20,
    note: "Para el PR",
  });

  assert.equal(outcome.ok, true);
  if (outcome.ok) {
    assert.equal(outcome.value.amount_mxn, "20.000000");
    assert.equal(outcome.value.balance_mxn, "30.000000");
    assert.equal(outcome.value.recipient_email, "dev@example.com");
    assert.equal(outcome.value.recipient_handle, "ada-dev");
    assert.equal(outcome.value.email_dispatched, true);
  }
  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.sender_handle, "@alexis-dev");
  assert.equal(sent[0]?.recipient_handle, "@ada-dev");
  assert.equal(sent[0]?.amount_mxn, "20");
  assert.equal(sent[0]?.redeem_url, "https://refillmx.app");
});

test("GiftCertificates returns ok with email_dispatched false if notifier throws", async () => {
  const ledger: GiftLedger = {
    async ensureCodiGiftRecipient() {
      return { ok: false, reason: "handle_not_found" };
    },
    async issueGiftFromBalance() {
      return { ok: true, senderHandle: "alexis-dev", balance: 10_000_000n };
    },
  };
  const notifier: GiftEmailNotifier = {
    async sendGiftCertificate() {
      throw new Error("Lambda unavailable");
    },
  };

  const gifts = new GiftCertificates(ledger, notifier);
  const outcome = await gifts.sendFromBalance("acc-1", {
    recipient_email: "dev@example.com",
    amount_mxn: 10,
  });

  assert.equal(outcome.ok, true);
  if (outcome.ok) assert.equal(outcome.value.email_dispatched, false);
});

test("LambdaGiftEmailAdapter sends an async Event invocation with JSON payload", async () => {
  const commands: InvokeCommand[] = [];
  const adapter = new LambdaGiftEmailAdapter("refillmx-send-gift-email", "us-east-2", {
    async send(command) {
      commands.push(command);
      return { StatusCode: 202 };
    },
  });

  const dispatched = await adapter.sendGiftCertificate({
    gift_id: "11111111-1111-4111-8111-111111111111",
    sender_handle: "@alexis-dev",
    recipient_email: "dev@example.com",
    amount_mxn: "50",
    note: "Gracias",
    issued_at: "2026-12-06T18:00:00.000Z",
  });

  assert.equal(dispatched, true);
  assert.equal(commands.length, 1);
  assert.equal(commands[0]?.input.FunctionName, "refillmx-send-gift-email");
  assert.equal(commands[0]?.input.InvocationType, "Event");
  const decoded = JSON.parse(new TextDecoder().decode(commands[0]?.input.Payload as Uint8Array));
  assert.equal(decoded.recipient_email, "dev@example.com");
  assert.equal(decoded.amount_mxn, "50");
});

test("GiftCertificates accepts a human recipient_name with spaces and forwards emailDigest", async () => {
  const sent: GiftEmailPayload[] = [];
  let seenDigest: string | undefined;
  let seenName: string | undefined;
  const ledger: GiftLedger = {
    async ensureCodiGiftRecipient() {
      return { ok: false, reason: "handle_not_found" };
    },
    async issueGiftFromBalance(_account, input) {
      seenDigest = input.recipientEmailDigest;
      seenName = input.recipientName;
      return {
        ok: true,
        senderHandle: "alexis-dev",
        balance: 30_000_000n,
        recipientName: input.recipientName,
        recipientInvited: true,
      };
    },
  };
  const notifier: GiftEmailNotifier = {
    async sendGiftCertificate(payload) {
      sent.push(payload);
      return true;
    },
  };

  const gifts = new GiftCertificates(ledger, notifier, "https://clabe402.xyz", (email) => "digest:" + email);
  const outcome = await gifts.sendFromBalance("acc-1", {
    recipient_email: "  Pedro@Example.com ",
    recipient_name: "Pedro Pascal",
    amount_mxn: 20,
    note: "Para que te alivianes",
  });

  assert.equal(outcome.ok, true);
  assert.equal(seenDigest, "digest:pedro@example.com");
  assert.equal(seenName, "Pedro Pascal");
  if (outcome.ok) {
    assert.equal(outcome.value.recipient_email, "pedro@example.com");
    assert.equal(outcome.value.recipient_name, "Pedro Pascal");
    assert.equal(outcome.value.recipient_invited, true);
    assert.equal(outcome.value.recipient_handle, undefined);
  }
  assert.equal(sent[0]?.recipient_name, "Pedro Pascal");
  assert.equal(sent[0]?.recipient_invited, true);
});
