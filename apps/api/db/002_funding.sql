ALTER TABLE codi_charges
  DROP CONSTRAINT IF EXISTS codi_charges_kind_check,
  ADD CONSTRAINT codi_charges_kind_check CHECK (kind IN ('SELF_TOPUP', 'FUND_MY_TOKENS')),
  ADD COLUMN IF NOT EXISTS supporter_name varchar(140),
  ADD COLUMN IF NOT EXISTS supporter_note varchar(140);
