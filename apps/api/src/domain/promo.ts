/**
 * Reglas del saldo regalado del acceso anticipado (portada /): vouchers de prueba que vencen tras el canje y el
 * bono que se gana pagando $0.01 MXN por CoDi. Todo cuenta contra un tope diario y total para no gastar de más
 * en GPU con tráfico abierto (LinkedIn).
 */
export type PromoPolicy = {
  /** Horas de acceso desde el canje de un voucher de prueba (0 = sin vencimiento). */
  voucherAccessHours: number;
  /** Saldo regalado máximo en 24 h móviles y en total, en micro-pesos. */
  budgetDayMicros: bigint;
  budgetTotalMicros: bigint;
  /** Campañas de jurado: sin vencimiento y fuera del tope. */
  priorityCampaigns: readonly string[];
  /** Canjes totales por tarjeta (voucher, QR, push); 0 = sin límite. Con 1, gana quien llegue primero. */
  slotsPerMethod: number;
  earlyAccess: {
    enabled: boolean;
    /** Lo que paga la persona: $0.01 MXN. */
    priceMicros: bigint;
    bonusMicros: bigint;
    /** Bonos por día (24 h móviles). */
    daily: number;
    accessHours: number;
  };
};

export const defaultPromoPolicy: PromoPolicy = {
  voucherAccessHours: 24,
  budgetDayMicros: 300_000_000n,
  budgetTotalMicros: 1_500_000_000n,
  priorityCampaigns: [],
  slotsPerMethod: 1,
  earlyAccess: { enabled: true, priceMicros: 10_000n, bonusMicros: 20_000_000n, daily: 15, accessHours: 24 },
};

export const pesosToMicros = (pesos: number) => BigInt(Math.round(pesos * 100)) * 10_000n;

/** Una recarga real de al menos este monto convierte una cuenta de prueba en cuenta normal (sin vencimiento). */
export const UNLOCK_TOPUP_MICROS = 10_000_000n;

export type SlotMethod = "voucher" | "qr" | "push";

export type TrialInfo = { method: "voucher" | "qr" | "push" | null; expiresAt: Date | null };

export type TopupTierPricing = {
  creditMxn: 10 | 20 | 50;
  creditMicros: bigint;
  chargeMxn: number;
  chargeMicros: bigint;
};

export type TopupPricingPolicy = {
  /** Activo: $10->$0.01, $20->$0.02, $50->$0.05 (usuarios normales); $0.01 en los tres montos para jueces. */
  promoPricingEnabled: boolean;
  /** Límite de saldo acreditado por día (hora CDMX) por cuenta; 0 = sin límite. Los jueces están exentos. */
  dailyLimitMicros: bigint;
};

export const defaultTopupPricingPolicy: TopupPricingPolicy = {
  promoPricingEnabled: false,
  dailyLimitMicros: 0n,
};

const PROMO_REGULAR_CHARGE_MXN: Record<number, number> = {
  10: 0.01,
  20: 0.02,
  50: 0.05,
};

const PROMO_JUDGE_CHARGE_MXN: Record<number, number> = {
  10: 0.01,
  20: 0.01,
  50: 0.01,
};

/**
 * Resuelve cuánto cobra CoDi/Pey (chargeMicros) vs cuánto saldo se abona a la cuenta (creditMicros)
 * para un monto solicitado ($10/$20/$50). Con el modo promocional apagado o para otros montos (ej. $0.01) es 1:1.
 */
export function resolveTopupPricing(
  requestedAmountMxn: number,
  opts: { promoPricingEnabled: boolean; isPriority: boolean },
): { creditMicros: bigint; chargeMicros: bigint; chargeMxn: number } {
  const creditMicros = pesosToMicros(requestedAmountMxn);
  if (!opts.promoPricingEnabled) {
    return { creditMicros, chargeMicros: creditMicros, chargeMxn: requestedAmountMxn };
  }
  const table = opts.isPriority ? PROMO_JUDGE_CHARGE_MXN : PROMO_REGULAR_CHARGE_MXN;
  const chargeMxn = table[requestedAmountMxn];
  if (chargeMxn === undefined) {
    return { creditMicros, chargeMicros: creditMicros, chargeMxn: requestedAmountMxn };
  }
  return { creditMicros, chargeMicros: pesosToMicros(chargeMxn), chargeMxn };
}

export function topupTiersFor(opts: { promoPricingEnabled: boolean; isPriority: boolean }): TopupTierPricing[] {
  return ([10, 20, 50] as const).map((creditMxn) => {
    const { creditMicros, chargeMicros, chargeMxn } = resolveTopupPricing(creditMxn, opts);
    return { creditMxn, creditMicros, chargeMxn, chargeMicros };
  });
}
