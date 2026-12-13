-- Auditoría del jurado: registro de cada llamada a pey y acceso de solo lectura por enlace personal.
-- Todo lo nuevo es de solo inserción salvo las columnas de revocación/última actividad de enlaces y sesiones.
-- Nada de aquí cambia saldos, cobros ni el ledger.

CREATE OR REPLACE FUNCTION reject_append_only_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END;
$$;

-- Una fila por cobro que pedimos a pey (outbound_create) y por webhook que llega (inbound_webhook), con su resultado.
-- charge_id no lleva FK a propósito: la fila se escribe fuera de la transacción del pago y nunca debe esperar
-- el candado del cobro ni fallar por él. No se guarda el cuerpo del webhook (puede traer la cuenta del pagador),
-- solo su huella SHA-256; ni teléfonos ni el QR.
CREATE TABLE IF NOT EXISTS pey_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  direction text NOT NULL CHECK (direction IN ('outbound_create', 'inbound_webhook')),
  result text NOT NULL CHECK (result IN ('created', 'rejected', 'timeout', 'error',
    'credited', 'duplicate', 'unauthorized', 'invalid', 'mismatch', 'unmatched', 'ignored')),
  charge_id uuid,
  method text CHECK (method IN ('qr', 'push', 'link')),
  event_type text CHECK (length(event_type) <= 80),
  http_status integer,
  latency_ms integer CHECK (latency_ms >= 0),
  amount_micros bigint,
  pey_charge_id text CHECK (length(pey_charge_id) <= 128),
  pey_transaction_id text CHECK (length(pey_transaction_id) <= 128),
  webhook_id text CHECK (length(webhook_id) <= 128),
  webhook_timestamp timestamptz,
  signature_valid boolean,
  body_sha256 text CHECK (body_sha256 ~ '^[0-9a-f]{64}$'),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pey_events_charge ON pey_events (charge_id, id) WHERE charge_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pey_events_created ON pey_events (created_at DESC);
CREATE INDEX IF NOT EXISTS pey_events_direction_result ON pey_events (direction, result, id DESC);
CREATE INDEX IF NOT EXISTS pey_events_transaction ON pey_events (pey_transaction_id) WHERE pey_transaction_id IS NOT NULL;

DROP TRIGGER IF EXISTS pey_events_immutable ON pey_events;
CREATE TRIGGER pey_events_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON pey_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_mutation();

-- La cadena cobro -> abono busca el movimiento TOPUP_CODI por el charge_id de su metadata.
CREATE INDEX IF NOT EXISTS ledger_topup_charge ON ledger_entries ((metadata_json->>'charge_id'))
  WHERE metadata_json ? 'charge_id';

-- Enlace personal de un juez. Solo se guarda el HMAC del secreto; el enlace se muestra una vez al crearlo.
CREATE TABLE IF NOT EXISTS auditor_grants (
  id uuid PRIMARY KEY,
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),
  secret_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Sesión de auditor (12 h como máximo, nunca más allá del enlace). Tabla distinta de admin_sessions:
-- un token de auditor jamás valida en /v1/admin.
CREATE TABLE IF NOT EXISTS auditor_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grant_id uuid NOT NULL REFERENCES auditor_grants,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auditor_sessions_grant ON auditor_sessions (grant_id, created_at DESC);

-- Qué consultó cada juez y cuándo. grant_id es NULL en un canje fallido (enlace desconocido).
CREATE TABLE IF NOT EXISTS auditor_access_log (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  grant_id uuid,
  session_id bigint,
  method text NOT NULL,
  route text NOT NULL CHECK (length(route) <= 120),
  query jsonb NOT NULL DEFAULT '{}',
  status integer NOT NULL,
  rows integer,
  ip_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auditor_access_log_grant ON auditor_access_log (grant_id, id DESC);

DROP TRIGGER IF EXISTS auditor_access_log_immutable ON auditor_access_log;
CREATE TRIGGER auditor_access_log_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON auditor_access_log
  FOR EACH STATEMENT EXECUTE FUNCTION reject_append_only_mutation();
