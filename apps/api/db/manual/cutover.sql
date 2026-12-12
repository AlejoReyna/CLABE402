-- Solo bajo autorización y con respaldo. No se ejecuta al desplegar.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE accounts, vouchers, admin_period IN SHARE ROW EXCLUSIVE MODE;
-- Un segundo corte falla antes de modificar cuentas. No tocar saldos, cobros ni canjes.
INSERT INTO admin_period (started_at, paused_accounts, paused_vouchers)
SELECT clock_timestamp(), ARRAY(SELECT id FROM accounts WHERE status='active'),
       ARRAY(SELECT code_hash FROM vouchers WHERE status='active');
UPDATE accounts SET status='paused' WHERE status='active';
UPDATE vouchers SET status='paused' WHERE status='active';
SELECT started_at, cardinality(paused_accounts) AS accounts, cardinality(paused_vouchers) AS vouchers FROM admin_period;
COMMIT;
