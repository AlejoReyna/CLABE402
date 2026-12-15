-- Recargas promocionales: amount_micros es lo que cobra CoDi/Pey ($0.01/$0.02/$0.05) y credit_micros es el saldo
-- que se abona a la cuenta ($10/$20/$50). NULL en credit_micros equivale a abonar amount_micros (1:1).
ALTER TABLE codi_charges
  ADD COLUMN IF NOT EXISTS credit_micros bigint CHECK (credit_micros IS NULL OR credit_micros > 0);
