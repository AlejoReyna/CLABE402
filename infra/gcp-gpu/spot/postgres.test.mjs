import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { campaign, DAY } from "./control.mjs";
import { install, transact } from "./postgres.mjs";
import { FIRST, sample } from "./laboratorio.mjs";

// Solo un socket Unix de laboratorio, nunca DATABASE_URL ni una conexión TCP.
const { Pool } = createRequire(new URL("../../../apps/api/package.json", import.meta.url))("pg");
const socket = process.env.SPOT_TEST_SOCKET;
test("PostgreSQL serializa 20 solicitudes y conserva el bloqueo tras reconectar", async t => {
  assert.match(socket ?? "", /^\/(private\/)?tmp\/mini-spot\.[A-Za-z0-9]+$/);
  const schema = "spot_" + randomUUID().replaceAll("-", "");
  const connect = () => new Pool({ host: socket, port: 56791, database: "postgres",
    user: process.env.USER, max: 5, options: "-c search_path=" + schema });
  const pool = connect();
  await pool.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  });
  const initial = campaign(FIRST, FIRST + 80 * DAY);
  await install(pool, initial);
  const request = { type: "start", now: FIRST, facts: sample(FIRST), operator: true, empty: true };
  const responses = await Promise.all(Array.from({ length: 20 }, () => transact(pool, request)));
  assert.equal(responses.filter(d => d.action === "reserve").length, 1);
  assert.equal(responses.filter(d => d.reason === "ocupada").length, 19);
  await assert.rejects(install(pool, initial), { code: "23505" });
  const other = connect();
  try {
    assert.equal((await transact(other, request)).reason, "ocupada");
    const close = await transact(other, { type: "kill" });
    assert.equal(close.action, "delete");
    assert.equal((await transact(pool, { type: "clean", name: close.name, empty: true })).action, "closed");
    assert.equal((await transact(other, request)).reason, "kill");
    const { rows: [{ state }] } = await other.query("SELECT state FROM mini_spot_control");
    assert.equal(state.sessions.length, 1);
    assert.equal(state.sessions[0].closed, true);
  } finally {
    await other.end();
  }
});
