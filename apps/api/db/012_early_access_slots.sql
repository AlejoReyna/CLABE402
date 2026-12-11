-- Acceso anticipado: cupos totales por tarjeta (voucher, QR, push). Con EARLY_ACCESS_SLOTS=1 solo la primera
-- persona de cada tarjeta se lleva el acceso; después la tarjeta se ve "Redimido" para todos.
CREATE TABLE IF NOT EXISTS early_access_slots (
  id bigserial PRIMARY KEY,
  method text NOT NULL CHECK (method IN ('voucher', 'qr', 'push')),
  account_id uuid NOT NULL UNIQUE REFERENCES accounts(id),
  taken_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS early_access_slots_method ON early_access_slots (method);
