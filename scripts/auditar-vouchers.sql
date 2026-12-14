-- Ejecutar desde una conexión de solo lectura a la base vigente. Sin códigos ni datos personales.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';
SET LOCAL TIME ZONE 'America/Monterrey';
SELECT CASE WHEN v.campaign = 'jurado' THEN 'jurado'
            WHEN v.campaign ILIKE '%linkedin%' THEN 'linkedin'
            ELSE 'otras' END AS grupo,
       count(*) AS codigos,
       sum(v.redemptions) AS canjes_historicos,
       coalesce(sum(v.max_redemptions - v.redemptions) FILTER (
         WHERE v.status = 'active' AND v.expires_at >= TIMESTAMPTZ '2026-12-20 00:00:00-06'
           AND (v.charge_id IS NULL OR c.status = 'PAID')), 0) AS cupos_vigentes_hasta_el_cierre
FROM vouchers v LEFT JOIN codi_charges c ON c.id = v.charge_id
GROUP BY 1;

SELECT CASE WHEN v.campaign = 'jurado' THEN 'jurado'
            WHEN v.campaign ILIKE '%linkedin%' THEN 'linkedin'
            ELSE 'otras' END AS grupo,
       count(*) AS canjes_desde_sabado,
       count(*) FILTER (WHERE EXISTS (
         SELECT 1 FROM usage_logs u WHERE u.account_id = r.account_id
           AND u.created_at >= r.created_at AND u.http_status = 200 AND u.completion_tokens > 0
       )) AS canjes_con_uso
FROM voucher_redemptions r JOIN vouchers v USING (code_hash)
WHERE r.created_at >= TIMESTAMPTZ '2026-12-12 00:00:00-06'
GROUP BY 1;
ROLLBACK;
