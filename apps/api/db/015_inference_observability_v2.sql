-- 014 se conserva para instalaciones que ya tienen filas de la primera iteración.
-- Las muestras v1 no tienen UUID y se excluyen de los informes v2.
ALTER TABLE inference_attempts
  DROP CONSTRAINT inference_attempts_outcome_check,
  ADD COLUMN request_id uuid,
  ADD COLUMN ordinal integer CHECK (ordinal > 0),
  ADD COLUMN round integer CHECK (round > 0),
  ADD COLUMN fallback_reason text CHECK (fallback_reason IN ('provider_rejected', 'gpu_warming', 'provider_unavailable')),
  ADD COLUMN gateway_outcome text CHECK (gateway_outcome IN ('accepted', 'rejected', 'failed', 'cancelled')),
  ADD COLUMN transport text CHECK (transport IN ('no_headers', 'headers_only', 'body_started', 'eof', 'terminal_frame', 'aborted', 'body_error')),
  ADD COLUMN inspection text CHECK (inspection IN ('valid', 'invalid', 'incomplete', 'uninspected_limit', 'not_applicable')),
  ADD COLUMN stream_mode text CHECK (stream_mode IN ('none', 'native', 'emulated')),
  ADD COLUMN first_text_ms integer CHECK (first_text_ms BETWEEN headers_ms AND duration_ms),
  ADD COLUMN last_output_ms integer CHECK (last_output_ms BETWEEN first_output_ms AND duration_ms),
  ADD COLUMN tool_output boolean,
  ADD COLUMN gpu_start_dispatched boolean,
  ADD CHECK (request_id IS NULL OR (
    ordinal IS NOT NULL AND round IS NOT NULL AND gateway_outcome IS NOT NULL AND
    transport IS NOT NULL AND inspection IS NOT NULL AND stream_mode IS NOT NULL AND
    tool_output IS NOT NULL AND gpu_start_dispatched IS NOT NULL AND
    outcome IN ('ok', 'provider_error', 'gpu_warming', 'timeout', 'network_error',
      'cancelled', 'interrupted', 'invalid_response', 'processing_error', 'uninspected')
  )),
  ADD UNIQUE (request_id, ordinal);

CREATE TABLE inference_requests (
  request_id uuid PRIMARY KEY,
  started_at timestamptz NOT NULL,
  protocol text NOT NULL CHECK (protocol IN ('chat', 'responses', 'messages')),
  requested_model_id text NOT NULL,
  stream_requested boolean NOT NULL,
  stream_effective boolean NOT NULL,
  workload text NOT NULL CHECK (workload IN ('text', 'image', 'tool_history', 'tools_declared')),
  model_id text,
  final_ordinal integer,
  attempts_started integer NOT NULL CHECK (attempts_started >= 0),
  rounds integer NOT NULL CHECK (rounds BETWEEN 0 AND attempts_started),
  tools_executed integer NOT NULL CHECK (tools_executed >= 0),
  tool_output boolean NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'rejected', 'provider_error', 'gpu_warming',
    'timeout', 'network_error', 'cancelled', 'interrupted', 'invalid_response', 'processing_error', 'uninspected')),
  http_status smallint NOT NULL CHECK (http_status BETWEEN 200 AND 599),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  billing_usage_source text CHECK (billing_usage_source IN ('provider', 'estimated', 'aggregate', 'synthetic')),
  CHECK (final_ordinal IS NOT DISTINCT FROM NULLIF(attempts_started, 0))
);

CREATE INDEX inference_requests_started_at ON inference_requests (started_at DESC);
