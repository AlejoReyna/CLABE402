-- Acceso anticipado (portada /): cuentas de prueba que vencen 24 h después del canje y el bono de $20 MXN
-- que se gana pagando $0.01 MXN por CoDi (QR o push). Todo el saldo regalado cuenta contra un tope diario y total.

-- Cuenta de prueba: deja de usar el modelo al vencer. Una recarga real (≥ $10) la vuelve cuenta normal (NULL).
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS access_expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS trial_method text CHECK (trial_method IN ('voucher', 'qr', 'push')),
  -- Red (hash truncado, igual que rate_limits) desde la que se abrió una cuenta de acceso anticipado por CoDi.
  ADD COLUMN IF NOT EXISTS signup_ip_hash text;

-- Horas de acceso desde el canje. NULL = el valor por defecto del gateway (VOUCHER_ACCESS_HOURS); 0 = sin vencimiento.
ALTER TABLE vouchers
  ADD COLUMN IF NOT EXISTS access_hours integer CHECK (access_hours BETWEEN 0 AND 8760);

ALTER TABLE codi_charges
  DROP CONSTRAINT IF EXISTS codi_charges_kind_check,
  ADD CONSTRAINT codi_charges_kind_check CHECK (kind IN ('SELF_TOPUP', 'FUND_MY_TOKENS', 'VOUCHER_FUND', 'EARLY_ACCESS'));

-- Un bono por cuenta, por cobro, por teléfono (push) y por cuenta que paga (si Pey la manda). Solo digests HMAC.
CREATE TABLE IF NOT EXISTS early_access_grants (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL UNIQUE REFERENCES accounts,
  charge_id uuid NOT NULL UNIQUE REFERENCES codi_charges,
  method text NOT NULL CHECK (method IN ('qr', 'push')),
  phone_digest text,
  payer_digest text,
  ip_hash text NOT NULL,
  bonus_micros bigint NOT NULL CHECK (bonus_micros >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS early_access_phone ON early_access_grants (phone_digest)
  WHERE phone_digest IS NOT NULL AND bonus_micros > 0;
CREATE UNIQUE INDEX IF NOT EXISTS early_access_payer ON early_access_grants (payer_digest)
  WHERE payer_digest IS NOT NULL AND bonus_micros > 0;
CREATE INDEX IF NOT EXISTS early_access_ip ON early_access_grants (ip_hash, created_at DESC);

-- Saldo regalado (vouchers de prueba y bonos) para medir el tope diario y total sin recorrer todo el ledger.
CREATE TABLE IF NOT EXISTS promo_credits (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts,
  source text NOT NULL CHECK (source IN ('voucher', 'early_access')),
  amount_micros bigint NOT NULL CHECK (amount_micros > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS promo_credits_created ON promo_credits (created_at DESC);
