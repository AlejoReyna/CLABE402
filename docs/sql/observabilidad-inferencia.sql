-- PostgreSQL 16 vía psql -X -v ON_ERROR_STOP=1.
-- Opcional: -v desde=2026-12-01T00:00:00Z -v hasta=2026-12-02T00:00:00Z
\if :{?desde}
\else
  SELECT (now() - interval '7 days')::text AS desde \gset
\endif
\if :{?hasta}
\else
  SELECT now()::text AS hasta \gset
\endif

BEGIN ISOLATION LEVEL REPEATABLE READ;

CREATE TEMP VIEW ventana_inferencia AS
SELECT :'desde'::timestamptz AS desde, :'hasta'::timestamptz AS hasta;

CREATE TEMP VIEW solicitudes_periodo AS
SELECT r.*, a.provider, a.gpu, a.region, a.inspection AS final_inspection, a.outcome AS final_attempt_outcome,
  COALESCE(r.outcome = 'ok' AND a.outcome = 'ok' AND a.inspection = 'valid', false) AS verified_success
FROM inference_requests r
CROSS JOIN ventana_inferencia v
LEFT JOIN inference_attempts a ON (a.request_id, a.ordinal) = (r.request_id, r.final_ordinal)
WHERE r.started_at >= v.desde AND r.started_at < v.hasta;

CREATE TEMP VIEW intentos_periodo AS
SELECT a.*, coalesce(r.protocol, 'unknown') AS protocol, coalesce(r.workload, 'unknown') AS workload,
  (a.outcome = 'ok' AND a.inspection = 'valid') AS verified_success,
  CASE WHEN a.outcome = 'ok' AND a.inspection = 'valid' AND a.stream_mode = 'native'
    AND a.last_output_ms > a.first_output_ms AND a.completion_tokens > 1
    THEN (a.completion_tokens - 1)::numeric * 1000 / (a.last_output_ms - a.first_output_ms)
  END AS estimated_output_tps
FROM inference_attempts a
LEFT JOIN inference_requests r USING (request_id)
CROSS JOIN ventana_inferencia v
WHERE a.request_id IS NOT NULL AND a.started_at >= v.desde AND a.started_at < v.hasta;

-- 1, 4, 5, 7, 12, 13. Atribución al modelo e infraestructura del intento final.
WITH rutas AS (
  SELECT a.request_id, bool_or(a.fallback_reason IS NOT NULL) AS fallback,
    bool_or(a.attempt > 1) AS retry, count(*) AS attempts_seen
  FROM inference_attempts a JOIN solicitudes_periodo r USING (request_id)
  GROUP BY a.request_id
)
SELECT s.model_id, s.provider, s.gpu, s.region, s.protocol,
  count(*) AS requests, count(*) FILTER (WHERE outcome = 'ok') AS gateway_ok,
  count(*) FILTER (WHERE verified_success) AS verified_ok,
  count(*) FILTER (WHERE outcome = 'ok' AND attempts_started = 0) AS ok_without_inference,
  count(*) FILTER (WHERE fallback) AS fallback_observed,
  count(*) FILTER (WHERE retry) AS retry_observed,
  count(*) FILTER (WHERE attempts_started > coalesce(attempts_seen, 0)) AS requests_with_missing_attempts,
  avg(rounds) FILTER (WHERE attempts_started > 0) AS avg_rounds_with_inference,
  count(*) FILTER (WHERE tools_executed > 0 OR tool_output) AS requests_using_tools,
  count(*) FILTER (WHERE stream_requested) AS stream_requested,
  count(*) FILTER (WHERE stream_effective) AS stream_delivered,
  percentile_cont(ARRAY[0.50,0.90,0.95,0.99]) WITHIN GROUP (ORDER BY duration_ms)
    FILTER (WHERE verified_success) AS request_latency_ms_p50_p90_p95_p99
FROM solicitudes_periodo s LEFT JOIN rutas USING (request_id)
GROUP BY s.model_id, s.provider, s.gpu, s.region, s.protocol
ORDER BY requests DESC;

-- 2, 6, 7, 8, 10, 11. Atribución al hardware de cada intento, incluido el que falló.
SELECT model_id, upstream_model_id, provider, gpu, region, protocol,
  count(*) AS attempts, count(*) FILTER (WHERE verified_success) AS verified_ok,
  count(*) FILTER (WHERE gateway_outcome = 'accepted') AS accepted_by_consumer,
  count(*) FILTER (WHERE outcome = 'gpu_warming') AS warming_probe_responses,
  count(*) FILTER (WHERE gpu_start_dispatched) AS start_calls_dispatched,
  count(*) FILTER (WHERE stream_mode = 'native') AS native_streams,
  count(*) FILTER (WHERE stream_mode = 'emulated') AS emulated_by_provider_adapter,
  count(*) FILTER (WHERE stream AND stream_mode = 'none' AND gateway_outcome = 'accepted') AS accepted_json_on_stream_request,
  count(*) FILTER (WHERE prompt_tokens IS NULL OR completion_tokens IS NULL) AS attempts_with_unknown_usage,
  sum(prompt_tokens) AS reported_input_tokens, sum(completion_tokens) AS reported_output_tokens,
  sum(cached_input_tokens) AS reported_cached_subset,
  avg(prompt_tokens) AS avg_reported_input_per_attempt, avg(completion_tokens) AS avg_reported_output_per_attempt,
  percentile_cont(ARRAY[0.50,0.90,0.95,0.99]) WITHIN GROUP (ORDER BY duration_ms)
    FILTER (WHERE verified_success) AS attempt_latency_ms_p50_p90_p95_p99,
  percentile_cont(ARRAY[0.50,0.95]) WITHIN GROUP (ORDER BY headers_ms) AS headers_ms_p50_p95,
  count(first_text_ms) FILTER (WHERE verified_success AND stream_mode = 'native') AS visible_ttft_samples,
  percentile_cont(ARRAY[0.50,0.95]) WITHIN GROUP (ORDER BY first_text_ms)
    FILTER (WHERE verified_success AND stream_mode = 'native') AS native_visible_ttft_ms_p50_p95,
  percentile_cont(ARRAY[0.50,0.95]) WITHIN GROUP (ORDER BY first_output_ms)
    FILTER (WHERE verified_success AND stream_mode = 'native') AS native_first_useful_ms_p50_p95,
  count(estimated_output_tps) AS tps_samples,
  percentile_cont(ARRAY[0.50,0.95]) WITHIN GROUP (ORDER BY estimated_output_tps) AS estimated_tps_p50_p95
FROM intentos_periodo
GROUP BY model_id, upstream_model_id, provider, gpu, region, protocol
ORDER BY attempts DESC;

-- 3. Cada muestra pertenece a una sola categoría por nivel.
WITH resultados AS (
  SELECT 'attempt' AS nivel, model_id, provider, gpu, region, protocol,
    CASE WHEN outcome = 'ok' AND NOT verified_success THEN inspection ELSE outcome END AS category
  FROM intentos_periodo
  UNION ALL
  SELECT 'request', model_id, provider, gpu, region, protocol,
    CASE WHEN outcome <> 'ok' THEN outcome
      WHEN verified_success THEN 'ok'
      WHEN attempts_started = 0 THEN 'ok_without_inference'
      WHEN final_attempt_outcome IS NULL THEN 'missing_final_attempt'
      WHEN final_attempt_outcome <> 'ok' THEN 'final_attempt_' || final_attempt_outcome
      ELSE final_inspection END
  FROM solicitudes_periodo
)
SELECT nivel, model_id, provider, gpu, region, protocol, category, count(*) AS samples,
  count(*) / sum(count(*)) OVER (PARTITION BY nivel, model_id, provider, gpu, region, protocol) AS share
FROM resultados
GROUP BY nivel, model_id, provider, gpu, region, protocol, category
ORDER BY nivel, model_id, samples DESC;

-- 9 y 17. Una fila por solicitud ANTES de unir el ledger. Los tokens de hardware
-- tienen atribución al modelo final de la solicitud aquí, no al dispositivo que
-- procesó cada token. Para atribución de infraestructura usar intentos_periodo.
WITH consumo AS (
  SELECT a.request_id, sum(a.prompt_tokens) AS input, sum(a.completion_tokens) AS output,
    count(*) AS attempts_seen, count(*) FILTER (WHERE a.prompt_tokens IS NOT NULL AND a.completion_tokens IS NOT NULL) AS known
  FROM inference_attempts a JOIN solicitudes_periodo s USING (request_id)
  GROUP BY a.request_id
)
SELECT s.model_id, s.provider, s.gpu, s.region, s.protocol, s.workload, s.billing_usage_source,
  count(*) AS requests, count(u.id) AS settled_requests,
  sum(u.prompt_tokens) AS billed_input, sum(u.completion_tokens) AS billed_output,
  avg(u.prompt_tokens) AS avg_billed_input, avg(u.completion_tokens) AS avg_billed_output,
  percentile_cont(ARRAY[0.50,0.90,0.95,0.99])
    WITHIN GROUP (ORDER BY u.prompt_tokens::bigint + u.completion_tokens) AS billed_tokens_p50_p90_p95_p99,
  sum(u.cost_mxn_micros) / 1000000.0 AS realized_mxn,
  sum(c.input) AS reported_infra_input, sum(c.output) AS reported_infra_output,
  count(*) FILTER (WHERE s.attempts_started > 0 AND c.known = s.attempts_started) AS requests_with_full_reported_usage,
  avg(c.input) FILTER (WHERE c.known = s.attempts_started) AS avg_infra_input_when_complete,
  avg(c.output) FILTER (WHERE c.known = s.attempts_started) AS avg_infra_output_when_complete
FROM solicitudes_periodo s
LEFT JOIN consumo c USING (request_id)
LEFT JOIN usage_logs u ON u.id = s.request_id
GROUP BY s.model_id, s.provider, s.gpu, s.region, s.protocol, s.workload, s.billing_usage_source
ORDER BY requests DESC;

-- 14. Desperdicio y amplificación observados por dimensión, limitados a uso reportado.
WITH datos AS (
  SELECT *, prompt_tokens::bigint + completion_tokens AS tokens FROM intentos_periodo
)
SELECT model_id, provider, gpu, region, protocol,
  sum(tokens) FILTER (WHERE attempt = 1) AS known_first_attempt_tokens,
  sum(tokens) FILTER (WHERE attempt > 1) AS known_retry_tokens,
  sum(tokens) FILTER (WHERE NOT verified_success) AS known_nonverified_tokens,
  sum(tokens) FILTER (WHERE outcome <> 'ok') AS known_failed_tokens,
  count(*) FILTER (WHERE outcome <> 'ok' AND tokens IS NULL) AS failures_without_usage,
  count(*) FILTER (WHERE attempt > 1 AND tokens IS NULL) AS retries_without_usage,
  sum(tokens)::numeric / nullif(sum(tokens) FILTER (WHERE attempt = 1), 0) AS known_retry_amplification
FROM datos
GROUP BY model_id, provider, gpu, region, protocol;

-- 15. Pico observado de intervalos que se solapan: [inicio, fin), recortados a la ventana.
-- Al agrupar deltas del mismo instante, los intervalos adyacentes no se solapan.
WITH intervalos AS (
  SELECT a.model_id, a.provider, a.gpu, a.region, coalesce(r.protocol, 'unknown') AS protocol,
    greatest(a.started_at, v.desde) AS comienzo,
    least(a.started_at + a.duration_ms * interval '1 ms', v.hasta) AS fin
  FROM inference_attempts a LEFT JOIN inference_requests r USING (request_id)
  CROSS JOIN ventana_inferencia v
  WHERE a.request_id IS NOT NULL AND a.started_at < v.hasta AND v.desde < v.hasta
    AND a.started_at + a.duration_ms * interval '1 ms' > v.desde
    AND a.duration_ms > 0 AND a.http_status BETWEEN 200 AND 299
), deltas AS (
  SELECT model_id, provider, gpu, region, protocol, instante, sum(delta) AS delta
  FROM intervalos CROSS JOIN LATERAL (VALUES (comienzo, 1), (fin, -1)) d(instante, delta)
  GROUP BY model_id, provider, gpu, region, protocol, instante
), solapamiento AS (
  SELECT *, sum(delta) OVER (PARTITION BY model_id, provider, gpu, region, protocol ORDER BY instante) AS activos
  FROM deltas
)
SELECT model_id, provider, gpu, region, protocol, max(activos) AS observed_peak
FROM solapamiento
GROUP BY model_id, provider, gpu, region, protocol;

-- 16. Cobertura. Los contadores por proceso complementan estos controles.
WITH filas AS (
  SELECT s.request_id, s.protocol, s.attempts_started, count(a.id) AS persisted_attempts
  FROM solicitudes_periodo s LEFT JOIN inference_attempts a USING (request_id)
  GROUP BY s.request_id, s.protocol, s.attempts_started
)
SELECT protocol, sum(attempts_started) AS expected_attempts, sum(persisted_attempts) AS observed_attempts,
  sum(persisted_attempts) / nullif(sum(attempts_started), 0) AS linked_attempt_coverage
FROM filas GROUP BY protocol;

SELECT inspection, transport, gateway_outcome, count(*) AS attempts,
  count(*) FILTER (WHERE protocol = 'unknown') AS attempts_without_request,
  count(*) FILTER (WHERE gpu IS NULL) AS gpu_unknown,
  count(*) FILTER (WHERE prompt_tokens IS NULL OR completion_tokens IS NULL) AS usage_unknown
FROM intentos_periodo GROUP BY inspection, transport, gateway_outcome;

SELECT count(*) AS ledger_rows_in_window, count(r.request_id) AS ledger_rows_with_telemetry,
  count(r.request_id)::numeric / nullif(count(*), 0) AS settled_request_coverage
FROM usage_logs u LEFT JOIN inference_requests r ON r.request_id = u.id
CROSS JOIN ventana_inferencia v
WHERE u.created_at >= v.desde AND u.created_at < v.hasta;

ROLLBACK;
