CREATE TABLE IF NOT EXISTS inference_attempts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL,
  model_id text NOT NULL,
  upstream_model_id text NOT NULL,
  provider text,
  gpu text,
  region text,
  attempt smallint NOT NULL CHECK (attempt > 0),
  stream boolean NOT NULL,
  outcome text NOT NULL CHECK (outcome IN (
    'ok', 'http_error', 'gpu_warming', 'timeout', 'connection_error',
    'cancelled', 'stream_error', 'interrupted', 'invalid_response'
  )),
  http_status smallint CHECK (http_status BETWEEN 200 AND 599),
  headers_ms integer CHECK (headers_ms >= 0),
  first_output_ms integer CHECK (first_output_ms >= headers_ms),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0 AND duration_ms >= headers_ms AND duration_ms >= first_output_ms),
  prompt_tokens integer CHECK (prompt_tokens >= 0),
  completion_tokens integer CHECK (completion_tokens >= 0),
  cached_input_tokens integer CHECK (cached_input_tokens BETWEEN 0 AND prompt_tokens)
);

CREATE INDEX IF NOT EXISTS inference_attempts_started_at ON inference_attempts (started_at DESC);
