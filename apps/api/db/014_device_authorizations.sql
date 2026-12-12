-- Vinculación de terminal (clabe402 en la terminal, aprobada desde el navegador, al estilo RFC 8628).
-- El secreto del dispositivo (device_code) solo se guarda como sha256; el código corto (user_code) es lo que la
-- persona ve y compara. Una aprobación se consume una sola vez: al canjearla se crea una llave nueva y revocable
-- para la misma cuenta, con su propio key_hash (nunca se devuelve la llave del navegador ni se guarda en claro).
CREATE TABLE IF NOT EXISTS device_authorizations (
  id uuid PRIMARY KEY,
  device_code_hash text NOT NULL UNIQUE,
  user_code text NOT NULL,
  client text NOT NULL DEFAULT 'cli',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'denied', 'consumed', 'cancelled', 'expired')),
  account_id uuid REFERENCES accounts(id),
  ip_hash text NOT NULL,
  last_poll_at timestamptz,
  expires_at timestamptz NOT NULL,
  decided_at timestamptz,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at <= created_at + interval '5 minutes')
);
-- Un código corto activo a la vez; los vencidos se marcan 'expired' antes de crear uno nuevo.
CREATE UNIQUE INDEX IF NOT EXISTS device_authorizations_active_code
  ON device_authorizations (user_code) WHERE status IN ('pending', 'approved');
CREATE INDEX IF NOT EXISTS device_authorizations_expires ON device_authorizations (expires_at) WHERE status IN ('pending', 'approved');

-- Llaves creadas para una terminal: se pueden revocar desde la propia terminal (clabe402 logout).
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS created_via text;
ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS device_authorization_id uuid REFERENCES device_authorizations(id);
