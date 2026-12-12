-- Admin Console 2FA por correo: códigos OTP de un solo uso (hash HMAC, nunca el código)
-- y sesiones cortas tras verificarlos. La ADMIN_API_KEY sola ya no autoriza datos
-- cuando ADMIN_2FA_EMAIL está configurado; solo sirve para pedir el código y crear la sesión.
CREATE TABLE IF NOT EXISTS admin_login_codes (
  id BIGSERIAL PRIMARY KEY,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS admin_login_codes_email_created_idx
  ON admin_login_codes (email, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_sessions (
  id BIGSERIAL PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS admin_sessions_token_hash_idx
  ON admin_sessions (token_hash);
