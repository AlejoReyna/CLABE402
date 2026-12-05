CREATE TABLE IF NOT EXISTS accounts (
  id uuid PRIMARY KEY,
  handle text NOT NULL UNIQUE,
  email text,
  phone_mx text,
  balance_micros bigint NOT NULL DEFAULT 0 CHECK (balance_micros >= 0),
  low_balance_micros bigint NOT NULL DEFAULT 2000000 CHECK (low_balance_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  key_prefix text NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS codi_charges (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  pey_charge_id text UNIQUE,
  method text NOT NULL CHECK (method IN ('qr', 'push', 'link')),
  kind text NOT NULL DEFAULT 'SELF_TOPUP' CHECK (kind = 'SELF_TOPUP'),
  amount_micros bigint NOT NULL CHECK (amount_micros > 0),
  status text NOT NULL CHECK (status IN ('CREATING', 'PENDING', 'PAID', 'FAILED', 'EXPIRED')),
  concept text NOT NULL UNIQUE,
  reference text NOT NULL,
  phone_digest text,
  qr_payload text,
  payment_url text,
  expires_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS charges_account_latest ON codi_charges (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS charges_phone_latest ON codi_charges (phone_digest, created_at DESC);

CREATE TABLE IF NOT EXISTS ledger_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  type text NOT NULL CHECK (type IN ('TOPUP_CODI', 'USAGE_LLM', 'ADJUSTMENT')),
  amount_micros bigint NOT NULL,
  counterparty text NOT NULL CHECK (counterparty IN ('CODI_CLEARING', 'USAGE_REVENUE', 'ADJUSTMENTS')),
  counterparty_micros bigint GENERATED ALWAYS AS (-amount_micros) STORED,
  balance_after_micros bigint NOT NULL CHECK (balance_after_micros >= 0),
  idempotency_key text NOT NULL UNIQUE,
  metadata_json jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ledger_account_latest ON ledger_entries (account_id, id DESC);

CREATE OR REPLACE FUNCTION reject_ledger_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ledger_entries is append-only';
END;
$$;

DROP TRIGGER IF EXISTS ledger_immutable ON ledger_entries;
CREATE TRIGGER ledger_immutable BEFORE UPDATE OR DELETE OR TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION reject_ledger_mutation();

CREATE TABLE IF NOT EXISTS reservations (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  amount_micros bigint NOT NULL CHECK (amount_micros > 0),
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS reservations_account ON reservations (account_id, expires_at);

CREATE TABLE IF NOT EXISTS usage_logs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  model_id text NOT NULL,
  prompt_tokens integer NOT NULL CHECK (prompt_tokens >= 0),
  completion_tokens integer NOT NULL CHECK (completion_tokens >= 0),
  cost_usd_micros bigint NOT NULL CHECK (cost_usd_micros >= 0),
  cost_mxn_micros bigint NOT NULL CHECK (cost_mxn_micros >= 0),
  http_status integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS account_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS events_account_id ON account_events (account_id, id);
CREATE TABLE IF NOT EXISTS rate_limits (
  scope text NOT NULL,
  bucket integer NOT NULL,
  hits integer NOT NULL,
  PRIMARY KEY (scope, bucket)
);
