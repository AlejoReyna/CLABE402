ALTER TABLE usage_logs ADD COLUMN session_id uuid;
CREATE INDEX usage_account_recent ON usage_logs (account_id, created_at DESC);
CREATE INDEX usage_account_session ON usage_logs (account_id, session_id) WHERE session_id IS NOT NULL;
