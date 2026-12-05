ALTER TABLE accounts
  ADD COLUMN routing_mode text NOT NULL DEFAULT 'manual'
    CHECK (routing_mode IN ('manual', 'auto_saver'));
