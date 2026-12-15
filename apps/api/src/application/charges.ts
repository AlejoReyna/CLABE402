import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Charge, ChargeInput, FundDetails } from "@refillmx/shared";
import { decimal } from "../domain/money.js";
import type { ChargeStore, PaymentProvider, PeyEventRecorder } from "../ports/services.js";

export class Charges {
  constructor(
    private readonly store: ChargeStore,
    private readonly provider: PaymentProvider,
    private readonly hashingKey: string,
    private readonly recorder?: PeyEventRecorder,
  ) {}

  recipientKey(phone: string) {
    return createHmac("sha256", this.hashingKey).update(phone).digest("hex");
  }

  async create(account: string, input: Omit<ChargeInput, "amount_mxn"> & { amount_mxn: number; credit_mxn?: number }, fund?: FundDetails, voucherFund = false,
    earlyAccess = false) {
    const digest = input.phone_mx ? this.recipientKey(input.phone_mx) : undefined;
    const amountMicros = decimal(String(input.amount_mxn));
    const creditMicros = input.credit_mxn !== undefined ? decimal(String(input.credit_mxn)) : undefined;
    const { charge, reference, concept, created } = await this.store.prepare(
      account, amountMicros, input.method, digest, fund, voucherFund, earlyAccess, creditMicros,
    );
    if (!created) {
      let current = charge;
      const deadline = Date.now() + 9_500;
      while (current.status === "CREATING" && Date.now() < deadline) {
        await delay(150);
        const latest = await this.store.getCharge(charge.id);
        if (!latest || latest.status === "FAILED") throw new Error("Charge creation failed");
        current = latest;
      }
      return current;
    }
    const started = Date.now();
    let recorded = false;
    try {
      const provider = await this.provider.create(charge, concept, reference, input.phone_mx);
      this.recordOutbound(charge, "created", started, undefined, provider.providerId);
      recorded = true;
      return await this.store.completeCharge(charge, provider);
    } catch (error) {
      if (!recorded) this.recordOutbound(charge, outcome(error), started, httpStatus(error));
      await this.store.markChargeFailed(charge.id);
      throw error;
    }
  }

  private recordOutbound(charge: Charge, result: "created" | "rejected" | "timeout" | "error", started: number,
    status?: number, peyChargeId?: string) {
    try {
      this.recorder?.outbound({
        chargeId: charge.id, method: charge.method, amount: decimal(charge.amount_mxn), result,
        latencyMs: Math.max(0, Date.now() - started),
        ...(status !== undefined ? { httpStatus: status } : {}),
        ...(peyChargeId ? { peyChargeId } : {}),
      });
    } catch {
      // The audit log never gets in the way of a payment.
    }
  }
}

function outcome(error: unknown): "rejected" | "timeout" | "error" {
  if (httpStatus(error) !== undefined) return "rejected";
  const name = error instanceof Error ? error.name : "";
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "error";
}

function httpStatus(error: unknown) {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}
