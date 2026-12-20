import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspect, projectId } from "./policy.mjs";
import { inspectCloud } from "./inventory.mjs";

const project = "clabe402-spot-local";
const name = "mini-spot-2026-12-19";
const zone = "zones/us-east4-a";
const labels = { workload: "clabe402-spot", phase: "pilot" };
function fake(overrides = {}) {
  const vm = { id: "1", name, zone, labels, machineType: "g2-standard-4",
    scheduling: { provisioningModel: "SPOT" }, disks: [{ autoDelete: true, boot: true, source: name }] };
  const data = {
    instances: [vm], addresses: [], disks: [{ name, zone, labels, id: "2", type: "pd-balanced", sizeGb: 100 }],
    project: { projectId: project, labels: { ...labels, activation: "locked" } }, ...overrides,
  };
  const deleted = [];
  function run(cmd, kind, op, target) {
    if (cmd === "projects") return data.project;
    if (kind === "regions") return { quotas: [{ metric: "NVIDIA_L4_GPUS", limit: 1, usage: 0 }] };
    if (op === "list") return [...data[kind]];
    const r = data[kind].find(item => item.name === target);
    if (op === "describe") return r;
    if (op === "delete") {
      deleted.push(target);
      if (kind === "instances") data.disks = [];
      data[kind].splice(data[kind].indexOf(r), 1);
      return;
    }
    throw new Error("Operación imprevista");
  }
  return { run, data, deleted };
}

test("el inventario no muta recursos y exige verificar que no haya VM facturable", () => {
  const { run, deleted } = fake();
  assert.equal(inspectCloud(run, "status", project).instances, 1);
  assert.throws(() => inspectCloud(run, "verify", project), /pendientes/);
  assert.deepEqual(deleted, []);
});

test("el apagado solo elimina el piloto y es idempotente", () => {
  const { run, deleted } = fake();
  inspectCloud(run, "stop", project);
  inspectCloud(run, "stop", project);
  assert.deepEqual(deleted, [name]);
});

test("recupera un disco huérfano identificado sin tocar otros recursos", () => {
  const { run, deleted } = fake({ instances: [], disks: [
    { name, zone, labels, id: "2", type: "pd-balanced", sizeGb: "100" },
    { name: "ajeno", zone },
  ] });
  assert.throws(() => inspectCloud(run, "stop", project), /pendientes/);
  assert.deepEqual(deleted, [name]);
});

test("deniega proyecto de producción, etiquetas ajenas y recursos fuera de Virginia", () => {
  for (const change of [{ labels: {} }, { zone: "us-east1-b" }, { name: "otra" }, { scheduling: {} }]) {
    const { run, data, deleted } = fake();
    Object.assign(data.instances[0], change);
    assert.throws(() => inspectCloud(run, "stop", project));
    assert.deepEqual(deleted, []);
  }
  assert.throws(() => projectId("proyecto-principal"));
  assert.throws(() => inspectCloud(fake({ project: { projectId: project } }).run, "stop", project));
});

test("rechaza VM, recursos incompletos, cambios destructivos y permisos de alta", () => {
  for (const [address, after, actions] of [
    ["google_compute_instance.pilot", { project }, ["create"]],
    ["google_project.spot", {}, ["delete"]],
    ["google_project_iam_custom_role.guard", { project, permissions: ["compute.instances.create"] }, ["update"]],
    ["google_compute_region_instance_template.pilot", { project, machine_type: "g2-standard-4" }, ["create"]],
  ]) assert.throws(() => inspect({ complete: true, resource_changes: [
    { address, change: { after, actions } },
  ] }, project), /alcance|destructivo|Permisos|Plantilla/);
  assert.throws(() => inspect({ complete: true, resource_changes: [] }, project), /Faltan/);
});

test("no permite despachar despliegue ni apagado sin la opción explícita", () => {
  for (const operation of ["stop", "deploy", "start"]) {
    const r = spawnSync(process.execPath, ["dispatch.mjs", operation],
      { cwd: new URL(".", import.meta.url), env: { PATH: "" } });
    assert.equal(r.status, 2);
  }
});

test("el despliegue de preparación omite el sondeo del modelo y usa solo la CLI AWS simulada", t => {
  const dir = mkdtempSync(join(tmpdir(), "spot-aws-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "aws"), `#!/bin/sh
case "$2" in
  get-container-services) echo '{"url":"https://demo.invalid","state":"RUNNING"}' ;;
  create-container-service-deployment) echo '{"version":42}' ;;
  *) exit 1 ;;
esac
`, { mode: 0o700 });
  writeFileSync(join(dir, "offline.cjs"), "global.fetch = () => process.exit(90);");
  const result = spawnSync(process.execPath, ["--require", join(dir, "offline.cjs"),
    "scripts/deploy-lightsail.mjs", "us-east-2", ":refillmx.app.1"], {
    encoding: "utf8", cwd: new URL("../../", import.meta.url),
    env: { PATH: dir, TMPDIR: dir, SPOT_PREPARE_ONLY: "1", DATABASE_URL: "test",
      PEY_API_KEY: "test", PEY_WEBHOOK_SECRET: "test", UPSTREAM_LLM_API_KEY: "test",
      UPSTREAM_LLM_BASE_URL: "https://test.invalid" },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"version":42/);
});
