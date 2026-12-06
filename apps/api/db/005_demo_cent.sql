-- DEMO_CENT_MODE: pey collects charged_micros through CoDi, the ledger credits the nominal amount_micros.
-- Outside demo mode both values are always equal (enforced below), so real charges are unchanged.
ALTER TABLE codi_charges
  ADD COLUMN IF NOT EXISTS charged_micros bigint,
  ADD COLUMN IF NOT EXISTS demo_cent boolean NOT NULL DEFAULT false;
UPDATE codi_charges SET charged_micros = amount_micros WHERE charged_micros IS NULL;
ALTER TABLE codi_charges
  ALTER COLUMN charged_micros SET NOT NULL,
  DROP CONSTRAINT IF EXISTS codi_charges_charged_check,
  ADD CONSTRAINT codi_charges_charged_check CHECK (charged_micros > 0 AND (demo_cent OR charged_micros = amount_micros));
