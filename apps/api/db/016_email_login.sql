-- Entrada a la plataforma (chat y API) con correo y código de 6 dígitos. No da acceso al panel admin, que sigue
-- con sus propias tablas (admin_login_codes, admin_sessions). Solo se guardan digests HMAC del correo y del código.
CREATE TABLE IF NOT EXISTS user_login_codes (
  id bigserial PRIMARY KEY,
  email_digest text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS user_login_codes_email_created_idx ON user_login_codes (email_digest, created_at DESC);

-- Correo ya verificado con un código -> su cuenta de la plataforma. El correo que el admin escribe a mano en una
-- cuenta (accounts.email) no entra aquí, así que nadie puede tomar una cuenta del admin o del jurado por su correo.
CREATE TABLE IF NOT EXISTS account_logins (
  email_digest text PRIMARY KEY,
  account_id uuid NOT NULL UNIQUE REFERENCES accounts,
  signup_ip_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_logins_ip_created_idx ON account_logins (signup_ip_hash, created_at DESC);
