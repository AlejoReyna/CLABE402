-- Vouchers: codes handed out for free trial credit. Only the SHA-256 of each code is stored.
CREATE TABLE IF NOT EXISTS vouchers (
  code_hash text PRIMARY KEY,
  campaign text NOT NULL,
  amount_micros bigint NOT NULL CHECK (amount_micros > 0 AND amount_micros <= 100000000),
  max_redemptions integer NOT NULL CHECK (max_redemptions BETWEEN 1 AND 1000),
  redemptions integer NOT NULL DEFAULT 0 CHECK (redemptions >= 0 AND redemptions <= max_redemptions),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ip_hash is the same truncated SHA-256 used by the rate limits; it caps redemptions per network.
CREATE TABLE IF NOT EXISTS voucher_redemptions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code_hash text NOT NULL REFERENCES vouchers,
  account_id uuid NOT NULL REFERENCES accounts,
  ip_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS voucher_redemptions_ip ON voucher_redemptions (ip_hash, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS voucher_redemptions_code_ip ON voucher_redemptions (code_hash, ip_hash);
