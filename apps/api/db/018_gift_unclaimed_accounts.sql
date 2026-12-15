-- Cuentas pre-creadas por regalo/voucher para destinatarios que aún no se registran.
-- Tienen trato separado en la BD: status = 'unclaimed', registration_source = 'gift_voucher', sin API keys,
-- no cuentan como cuentas activas ni aparecen en /fund/:handle, y no tocan account_logins hasta que el
-- destinatario verifica su correo (POST /v1/auth/email/verify-code) y reclama su saldo.

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  WHERE c.conrelid = 'accounts'::regclass AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) LIKE '%paused%'
    AND pg_get_constraintdef(c.oid) LIKE '%status%';
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE accounts DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE accounts
  ADD CONSTRAINT accounts_status_check CHECK (status IN ('active', 'paused', 'unclaimed')),
  ADD COLUMN IF NOT EXISTS registration_source text NOT NULL DEFAULT 'standard'
    CHECK (registration_source IN ('standard', 'gift_voucher')),
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz;

CREATE INDEX IF NOT EXISTS accounts_registration_source_status
  ON accounts (registration_source, status, created_at DESC);

-- Vínculo temporal correo (digest HMAC) -> cuenta sin reclamar creada por regalo.
-- Separado de account_logins para no afectar el límite diario de registros por IP ni confundir
-- correos no verificados con sesiones verificadas. Al reclamar, se marca claimed_at y se inserta en account_logins.
CREATE TABLE IF NOT EXISTS gift_recipient_invites (
  email_digest text PRIMARY KEY,
  account_id uuid NOT NULL UNIQUE REFERENCES accounts,
  created_by_account_id uuid REFERENCES accounts,
  created_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz
);

CREATE INDEX IF NOT EXISTS gift_recipient_invites_unclaimed_idx
  ON gift_recipient_invites (created_at DESC)
  WHERE claimed_at IS NULL;
