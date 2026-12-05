ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS routing_mode text NOT NULL DEFAULT 'manual'
    CHECK (routing_mode IN ('manual', 'auto_saver'));
