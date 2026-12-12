-- Un único corte activo. La migración por sí sola no pausa ni cambia datos.
CREATE TABLE IF NOT EXISTS admin_period (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  started_at timestamptz NOT NULL,
  paused_accounts uuid[] NOT NULL,
  paused_vouchers text[] NOT NULL
);
