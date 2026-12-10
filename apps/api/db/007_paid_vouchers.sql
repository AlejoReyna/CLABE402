-- Paid vouchers: a voucher batch can be backed by one CoDi charge. Such a voucher is redeemable only after the
-- signed Pey webhook marks that charge PAID. Free trial vouchers keep charge_id NULL and work as before.
ALTER TABLE codi_charges
  DROP CONSTRAINT IF EXISTS codi_charges_kind_check,
  ADD CONSTRAINT codi_charges_kind_check CHECK (kind IN ('SELF_TOPUP', 'FUND_MY_TOKENS', 'VOUCHER_FUND'));
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS charge_id uuid REFERENCES codi_charges;
CREATE INDEX IF NOT EXISTS vouchers_charge ON vouchers (charge_id) WHERE charge_id IS NOT NULL;
