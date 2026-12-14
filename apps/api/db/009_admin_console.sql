-- Admin Console: account status/display name, voucher pause, ADMIN_ADJUST ledger type.
-- Ledger stays append-only (trigger from 001); this only widens the allowed type enum.
ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS display_name text,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused'));

ALTER TABLE vouchers
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'paused'));

DO $$
DECLARE
  constraint_name text;
BEGIN
  SELECT c.con FROM (
    SELECT conname AS con FROM pg_constraint
    WHERE conrelid = 'ledger_entries'::regclass AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%TOPUP_CODI%'
  ) c INTO constraint_name;
  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE ledger_entries DROP CONSTRAINT %I', constraint_name);
  END IF;
END $$;

ALTER TABLE ledger_entries
  ADD CONSTRAINT ledger_entries_type_admin_check
  CHECK (type IN ('TOPUP_CODI', 'USAGE_LLM', 'ADJUSTMENT', 'ADMIN_ADJUST'));

CREATE INDEX IF NOT EXISTS accounts_status_created ON accounts (status, created_at DESC);
CREATE INDEX IF NOT EXISTS vouchers_campaign_status ON vouchers (campaign, status);
