ALTER TABLE codi_charges
  DROP CONSTRAINT codi_charges_kind_check,
  ADD CONSTRAINT codi_charges_kind_check CHECK (kind IN ('SELF_TOPUP', 'FUND_MY_TOKENS')),
  ADD COLUMN supporter_name varchar(140),
  ADD COLUMN supporter_note varchar(140);
