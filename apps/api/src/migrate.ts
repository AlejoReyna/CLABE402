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
  await connection.query("COMMIT");
} catch (error) {
  await connection.query("ROLLBACK");
  throw error;
} finally {
  connection.release();
  await pool.end();
}
