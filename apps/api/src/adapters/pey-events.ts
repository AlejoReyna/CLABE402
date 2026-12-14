import type { Pool } from "pg";
import type { PeyEventRecorder } from "../ports/services.js";

type Outbound = Parameters<PeyEventRecorder["outbound"]>[0];
type Inbound = Parameters<PeyEventRecorder["inbound"]>[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Webhooks that credit nothing (bad signature, unknown event) are capped so noise can't fill the table. */
const NOISE_PER_MINUTE = 120;

/**
 * Writes pey_events rows after the fact, outside the payment transaction. Fire and forget: a failed insert
 * is logged and dropped, so the audit log can never delay or fail a payment.
 */
export class PeyEventLog implements PeyEventRecorder {
  private noise = { minute: 0, count: 0 };
  /** Resolves when every insert started so far has settled. Tests await it. */
  pending: Promise<void> = Promise.resolve();

  constructor(private readonly pool: Pool) {}

  outbound(event: Outbound) {
    this.track(this.pool.query(`
      INSERT INTO pey_events (direction, result, charge_id, method, http_status, latency_ms, amount_micros, pey_charge_id)
      VALUES ('outbound_create', $1, $2, $3, $4, $5, $6, $7)`, [
      event.result, event.chargeId, event.method, event.httpStatus ?? null, event.latencyMs,
      String(event.amount), event.peyChargeId?.slice(0, 128) ?? null,
    ]));
  }

  inbound(event: Inbound) {
    const meaningful = event.result === "credited" || event.result === "duplicate" || event.result === "mismatch"
      || event.result === "error";
    if (!meaningful && !this.allowNoise()) return;
    // A forged webhook only leaves its delivery id, timestamp and body hash: nothing it claims is stored.
    const trusted = event.signatureValid;
    const metadataCharge = trusted && event.chargeId && UUID.test(event.chargeId) ? event.chargeId : null;
    this.track(this.pool.query(`
      INSERT INTO pey_events (direction, result, charge_id, method, event_type, amount_micros, pey_charge_id,
        pey_transaction_id, webhook_id, webhook_timestamp, signature_valid, body_sha256, paid_at)
      VALUES ('inbound_webhook', $1,
        COALESCE((SELECT id FROM codi_charges WHERE $2::text IS NOT NULL AND pey_charge_id = $2::text
          ORDER BY created_at DESC LIMIT 1), $3::uuid),
        $4, $5, $6, $2, $7, $8, $9, $10, $11, $12)`, [
      event.result,
      trusted ? event.providerId?.slice(0, 128) ?? null : null,
      metadataCharge,
      trusted ? event.method ?? null : null,
      trusted ? event.eventType?.slice(0, 80) ?? null : null,
      trusted && event.amount !== undefined ? String(event.amount) : null,
      trusted ? event.transactionId?.slice(0, 128) ?? null : null,
      event.webhookId?.slice(0, 128) ?? null,
      event.webhookTimestamp ?? null,
      event.signatureValid,
      event.bodySha256,
      trusted ? event.paidAt ?? null : null,
    ]));
  }

  private allowNoise() {
    const minute = Math.floor(Date.now() / 60_000);
    if (minute !== this.noise.minute) this.noise = { minute, count: 0 };
    return ++this.noise.count <= NOISE_PER_MINUTE;
  }

  private track(insert: Promise<unknown>) {
    const settled = insert.then(() => undefined, (error: unknown) => {
      console.warn({ event: "pey_event_log_failed", code: (error as { code?: string })?.code ?? "unknown" });
    });
    this.pending = Promise.all([this.pending, settled]).then(() => undefined);
  }
}
