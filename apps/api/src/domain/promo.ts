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
