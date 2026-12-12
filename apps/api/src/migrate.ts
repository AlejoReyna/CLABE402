import { readdir, readFile } from "node:fs/promises";
import { Pool } from "pg";
import { z } from "zod";

const pool = new Pool({ connectionString: z.string().url().parse(process.env.DATABASE_URL) });
const connection = await pool.connect();
try {
  await connection.query("BEGIN");
  await connection.query("SELECT pg_advisory_xact_lock(381498922)");
  await connection.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY)");
  const directory = new URL("../db/", import.meta.url);
  for (const name of (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort()) {
    if ((await connection.query("SELECT 1 FROM schema_migrations WHERE name = $1", [name])).rowCount) continue;
    await connection.query(await readFile(new URL(name, directory), "utf8"));
    await connection.query("INSERT INTO schema_migrations (name) VALUES ($1)", [name]);
    console.log("Migración aplicada", name);
  }
  // Opt-in explícito. Nunca repetir al reiniciar, ni siquiera tras revertir el periodo.
  const cutover = process.env.ADMIN_CUTOVER;
  const marker = "manual/admin-cutover-20261212";
  if (cutover === "20261212" && !(await connection.query("SELECT 1 FROM schema_migrations WHERE name = $1", [marker])).rowCount) {
    await connection.query("SET LOCAL lock_timeout = '5s'");
    await connection.query("LOCK TABLE accounts, vouchers, admin_period IN SHARE ROW EXCLUSIVE MODE");
    const { rows: [counts] } = await connection.query(`
      SELECT (SELECT count(*)::int FROM accounts) AS accounts,
             (SELECT count(*)::int FROM vouchers) AS vouchers,
             (SELECT count(*)::int FROM codi_charges) AS charges,
             (SELECT count(*)::int FROM ledger_entries) AS ledger`);
    console.log("Control previo del corte", counts);
    if (counts.accounts === 24 && counts.vouchers === 1 && counts.charges === 34 && counts.ledger === 58) {
      await connection.query(await readFile(new URL("manual/cutover.sql", directory), "utf8"));
      await connection.query("INSERT INTO schema_migrations (name) VALUES ($1)", [marker]);
      console.log("Corte operativo aplicado");
    } else {
      console.warn("Corte omitido: revisar cambios desde la captura");
    }
  }
  await connection.query("COMMIT");
} catch (error) {
  await connection.query("ROLLBACK");
  throw error;
} finally {
  connection.release();
  await pool.end();
}
