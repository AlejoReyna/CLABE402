import { createHmac } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ChargeInput, FundDetails } from "@refillmx/shared";
import { decimal } from "../domain/money.js";
import type { ChargeStore, PaymentProvider } from "../ports/services.js";

export class Charges {
  constructor(
    private readonly store: ChargeStore,
    private readonly provider: PaymentProvider,
    private readonly hashingKey: string,
  ) {}

  recipientKey(phone: string) {
    return createHmac("sha256", this.hashingKey).update(phone).digest("hex");
  }

  async create(account: string, input: Omit<ChargeInput, "amount_mxn"> & { amount_mxn: number }, fund?: FundDetails, voucherFund = false,
    earlyAccess = false) {
    const digest = input.phone_mx ? this.recipientKey(input.phone_mx) : undefined;
    const { charge, reference, concept, created } = await this.store.prepare(
      account, decimal(String(input.amount_mxn)), input.method, digest, fund, voucherFund, earlyAccess,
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
    try {
      const provider = await this.provider.create(charge, concept, reference, input.phone_mx);
      return await this.store.completeCharge(charge, provider);
    } catch (error) {
      await this.store.markChargeFailed(charge.id);
      throw error;
    }
  }
}
