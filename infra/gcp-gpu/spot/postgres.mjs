import { decide } from "./control.mjs";

// Una sola campaña por tabla. El proceso que lee o modifica el estado no
// puede inicializar una campaña por accidente si desapareció la anterior.
export async function install(client, state) {
  await client.query(`CREATE TABLE IF NOT EXISTS mini_spot_control (
    singleton boolean PRIMARY KEY CHECK (singleton),
    state jsonb NOT NULL
  )`);
  await client.query("INSERT INTO mini_spot_control VALUES(true,$1)", [state]);
}

export async function transact(pool, event) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT state FROM mini_spot_control WHERE singleton FOR UPDATE");
    if (rows.length !== 1) throw new Error("Falta la campaña");
    const { state } = rows[0];
    const decision = decide(state, event);
    await client.query("UPDATE mini_spot_control SET state=$1 WHERE singleton", [state]);
    await client.query("COMMIT");
    return decision;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
