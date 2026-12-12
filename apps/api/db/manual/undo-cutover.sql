-- Reactivar solo los registros que pausó el corte. No afecta altas posteriores.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE accounts, vouchers, admin_period IN SHARE ROW EXCLUSIVE MODE;
UPDATE accounts a SET status='active' FROM admin_period p WHERE a.id=ANY(p.paused_accounts) AND a.status='paused';
UPDATE vouchers v SET status='active' FROM admin_period p WHERE v.code_hash=ANY(p.paused_vouchers) AND v.status='paused';
DELETE FROM admin_period;
COMMIT;
