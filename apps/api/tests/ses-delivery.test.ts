import assert from "node:assert/strict";
import test from "node:test";
import {
  DeleteSuppressedDestinationCommand,
  GetSuppressedDestinationCommand,
  type SendEmailCommand,
} from "@aws-sdk/client-sesv2";
import { SesAdminOtpAdapter, SesLoginCodeAdapter } from "../src/adapters/ses-otp-email.js";
import { senderWarning, type SesSuppressionClient } from "../src/adapters/ses-delivery.js";

function namedError(name: string) {
  const error = new Error(name);
  error.name = name;
  return error;
}

function fakes(reason?: "BOUNCE" | "COMPLAINT" | Error) {
  const sent: SendEmailCommand[] = [];
  const calls: string[] = [];
  const sender = {
    async send(command: SendEmailCommand) {
      sent.push(command);
      return { MessageId: "msg-1" };
    },
  };
  const suppression: SesSuppressionClient = {
    async send(command) {
      if (command instanceof GetSuppressedDestinationCommand) {
        calls.push("get:" + command.input.EmailAddress);
        if (reason instanceof Error) throw reason;
        if (!reason) throw namedError("NotFoundException");
        return { SuppressedDestination: { EmailAddress: command.input.EmailAddress, Reason: reason, LastUpdateTime: new Date("2026-12-16T05:00:00Z") } };
      }
      if (command instanceof DeleteSuppressedDestinationCommand) {
        calls.push("delete:" + command.input.EmailAddress);
        return {};
      }
      throw new Error("unexpected command");
    },
  };
  return { sent, calls, sender, suppression };
}

test("login code: a Gmail address suppressed by a past bounce is cleared before the code is sent", async () => {
  const { sent, calls, sender, suppression } = fakes("BOUNCE");
  const adapter = new SesLoginCodeAdapter("codigos@clabe402.xyz", "us-east-2", sender, undefined, suppression);
  const ok = await adapter.sendLoginCode({ to: "persona@gmail.com", code: "123456", expiresMinutes: 10 });
  assert.equal(ok, true);
  assert.deepEqual(calls, ["get:persona@gmail.com", "delete:persona@gmail.com"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.input.FromEmailAddress, "codigos@clabe402.xyz");
  assert.match(sent[0]!.input.Content?.Simple?.Body?.Text?.Data ?? "", /123456/);
});

test("login code: a complaint stays on the suppression list (never removed)", async () => {
  const { sent, calls, sender, suppression } = fakes("COMPLAINT");
  const adapter = new SesLoginCodeAdapter("codigos@clabe402.xyz", "us-east-2", sender, undefined, suppression);
  assert.equal(await adapter.sendLoginCode({ to: "persona@gmail.com", code: "123456", expiresMinutes: 10 }), true);
  assert.deepEqual(calls, ["get:persona@gmail.com"]);
  assert.equal(sent.length, 1);
});

test("login code: not suppressed means a single lookup and a normal send", async () => {
  const { sent, calls, sender, suppression } = fakes();
  const adapter = new SesLoginCodeAdapter("codigos@clabe402.xyz", "us-east-2", sender, undefined, suppression);
  assert.equal(await adapter.sendLoginCode({ to: "persona@gmail.com", code: "654321", expiresMinutes: 10 }), true);
  assert.deepEqual(calls, ["get:persona@gmail.com"]);
  assert.equal(sent.length, 1);
});

test("admin OTP: without suppression permissions it stops checking and still sends", async () => {
  const { sent, calls, sender, suppression } = fakes(namedError("AccessDeniedException"));
  const adapter = new SesAdminOtpAdapter("codigos@clabe402.xyz", "us-east-2", sender, undefined, suppression);
  assert.equal(await adapter.sendAdminOtp({ to: "admin@gmail.com", code: "111111", expiresMinutes: 10 }), true);
  assert.equal(await adapter.sendAdminOtp({ to: "admin@gmail.com", code: "222222", expiresMinutes: 10 }), true);
  assert.deepEqual(calls, ["get:admin@gmail.com"]);
  assert.equal(sent.length, 2);
});

test("login code: a test client with no suppression client never looks up the list", async () => {
  const sent: SendEmailCommand[] = [];
  const adapter = new SesLoginCodeAdapter("codigos@clabe402.xyz", "us-east-2", {
    async send(command) {
      sent.push(command);
      return {};
    },
  });
  assert.equal(await adapter.sendLoginCode({ to: "persona@gmail.com", code: "123456", expiresMinutes: 10 }), true);
  assert.equal(sent.length, 1);
});

test("login code: an SES error is reported as not sent", async () => {
  const adapter = new SesLoginCodeAdapter("codigos@clabe402.xyz", "us-east-2", {
    async send() {
      throw namedError("MessageRejected");
    },
  });
  assert.equal(await adapter.sendLoginCode({ to: "persona@gmail.com", code: "123456", expiresMinutes: 10 }), false);
});

test("senderWarning flags a free mailbox as sender and accepts the project domain", () => {
  assert.match(senderWarning("alguien@gmail.com") ?? "", /@gmail\.com/);
  assert.equal(senderWarning("codigos@clabe402.xyz"), undefined);
  assert.equal(senderWarning(undefined), undefined);
});
