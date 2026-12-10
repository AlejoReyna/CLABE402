-- Gift vouchers: a user turns balance into a code (CLBE-XXXX-XXXX) that anyone can redeem into a new account.
-- The amount leaves the sender's balance when the voucher is issued. If nobody redeems it before it expires,
-- refunded_at marks the day it went back to the sender (one refund per gift_id, enforced by the ledger key too).
ALTER TABLE vouchers
  ADD COLUMN IF NOT EXISTS gift_id uuid UNIQUE,
  ADD COLUMN IF NOT EXISTS sender_account_id uuid REFERENCES accounts,
  ADD COLUMN IF NOT EXISTS sender_name text,
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS recipient_email text,
  ADD COLUMN IF NOT EXISTS refunded_at timestamptz;
CREATE INDEX IF NOT EXISTS vouchers_gift_refund ON vouchers (expires_at)
  WHERE gift_id IS NOT NULL AND refunded_at IS NULL;
