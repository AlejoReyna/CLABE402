import type { Pool } from "pg";
import type { InferenceAttempt, InferenceMetrics, InferenceRequest } from "../application/inference-observability.js";

type Sample = { attempt: InferenceAttempt } | { request: InferenceRequest };

// These lists are also the serialization allowlist. In particular the writer
// never serializes an entire caller-owned object, even if it has a valid type.
const attemptFields = [
  "request_id", "ordinal", "started_at", "model_id", "upstream_model_id", "provider", "gpu", "region",
  "round", "attempt", "stream", "fallback_reason", "outcome", "gateway_outcome", "transport", "inspection",
  "stream_mode", "http_status", "headers_ms", "first_output_ms", "first_text_ms", "last_output_ms", "duration_ms",
  "prompt_tokens", "completion_tokens", "cached_input_tokens", "tool_output", "gpu_start_dispatched",
] as const;
const requestFields = [
  "request_id", "started_at", "protocol", "requested_model_id", "stream_requested", "stream_effective",
  "workload", "model_id", "final_ordinal", "attempts_started", "rounds", "tools_executed", "tool_output",
  "outcome", "http_status", "duration_ms", "billing_usage_source",
] as const;

function fields<T>(row: T, keys: readonly (keyof T)[]) {
  return Object.fromEntries(keys.map((key) => [key, row[key]]));
}

const attemptColumns = attemptFields.join(", ");
const requestColumns = requestFields.join(", ");
const insert = `
  WITH attempts AS (
    INSERT INTO inference_attempts (${attemptColumns})
    SELECT ${attemptColumns} FROM jsonb_populate_recordset(NULL::inference_attempts, $1::jsonb)
    RETURNING 1
  ), requests AS (
    INSERT INTO inference_requests (${requestColumns})
    SELECT ${requestColumns} FROM jsonb_populate_recordset(NULL::inference_requests, $2::jsonb)
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM attempts) + (SELECT count(*) FROM requests)
`;

/** Serialize bounded batches independently of the billing pool. */
export class PostgresInferenceMetrics implements InferenceMetrics {
  private readonly pending: Sample[] = [];
  private writing?: Promise<void>;
  private inFlight = 0;
  private closed = false;
  private abandoned = false;
  private readonly totals = {
    received: 0, persisted: 0, dropped_saturation: 0, dropped_write: 0,
    dropped_shutdown: 0, unconfirmed_shutdown: 0, persistence_errors: 0,
  };

  constructor(private readonly pool: Pick<Pool, "query">) {}

  stats() {
    return { ...this.totals, queue_depth: this.pending.length, in_flight: this.inFlight };
  }

  record(attempt: InferenceAttempt) {
    this.enqueue({ attempt });
  }

  recordRequest(request: InferenceRequest) {
    this.enqueue({ request });
  }

  private enqueue(sample: Sample) {
    this.totals.received++;
    if (this.closed) {
      this.totals.dropped_shutdown++;
      return;
    }
    if (this.pending.length >= 256) {
      this.totals.dropped_saturation++;
      return;
    }
    this.pending.push(sample);
    this.writing ??= Promise.resolve().then(() => this.write()).finally(() => { this.writing = undefined; });
  }

  private async write() {
    while (this.pending.length) {
      const batch = this.pending.splice(0, 64);
      this.inFlight = batch.length;
      try {
        const attempts = [];
        const requests = [];
        for (const sample of batch) {
          if ("attempt" in sample) {
            const { upstream_stream_requested, ...attempt } = sample.attempt;
            attempts.push(fields({ ...attempt, stream: upstream_stream_requested }, attemptFields));
          } else {
            requests.push(fields(sample.request, requestFields));
          }
        }
        await this.pool.query(insert, [JSON.stringify(attempts), JSON.stringify(requests)]);
        if (!this.abandoned) this.totals.persisted += batch.length;
      } catch {
        if (!this.abandoned) {
          this.totals.persistence_errors++;
          this.totals.dropped_write += batch.length;
        }
      } finally {
        this.inFlight = 0;
      }
    }
  }

  async close(timeoutMs = 1500) {
    this.closed = true;
    if (!this.writing) return this.stats();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const drained = await Promise.race([
        this.writing.then(() => true),
        new Promise<false>((resolve) => { timeout = setTimeout(() => resolve(false), timeoutMs); }),
      ]);
      if (!drained && !this.abandoned) {
        this.abandoned = true;
        this.totals.dropped_shutdown += this.pending.splice(0).length;
        this.totals.unconfirmed_shutdown += this.inFlight;
        this.inFlight = 0;
      }
    } finally {
      if (timeout) clearTimeout(timeout);
    }
    return this.stats();
  }
}
