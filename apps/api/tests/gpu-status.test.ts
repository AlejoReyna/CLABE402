import { test } from "node:test";
import assert from "node:assert/strict";
import { awsReason, gpuStatus } from "../src/domain/gpu-status.js";
import { Ec2GpuWaker } from "../src/adapters/gpu-waker.js";

const now = new Date("2026-12-12T18:00:00Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);

test("apagada y nadie la ha pedido: off", () => {
  assert.equal(gpuStatus({ instance: { state: "stopped" }, modelReady: false, now }).state, "off");
});

test("recién pedida, AWS aún dice stopped: starting", () => {
  const status = gpuStatus({ instance: { state: "stopped" }, modelReady: false, lastStart: { at: ago(10) }, now });
  assert.equal(status.state, "starting");
  assert.equal(status.since, ago(10).toISOString());
});

test("pedida hace más de 45 s y sigue detenida: atorada porque la máquina no arranca", () => {
  const status = gpuStatus({ instance: { state: "stopped" }, modelReady: false, lastStart: { at: ago(90) }, now });
  assert.equal(status.state, "stuck");
  assert.equal(status.reason, "machine_not_starting");
});

test("AWS rechazó el arranque por capacidad: atorada con la razón", () => {
  const status = gpuStatus({
    instance: { state: "stopped" }, modelReady: false,
    lastStart: { at: ago(5), error: "InsufficientInstanceCapacity" }, now,
  });
  assert.equal(status.state, "stuck");
  assert.equal(status.reason, "aws_capacity");
});

test("máquina prendida y modelo cargando: loading; pasados 6 min: atorada por el modelo", () => {
  assert.equal(gpuStatus({ instance: { state: "running", launchedAt: ago(60) }, modelReady: false, now }).state, "loading");
  const slow = gpuStatus({ instance: { state: "running", launchedAt: ago(7 * 60) }, modelReady: false, now });
  assert.equal(slow.state, "stuck");
  assert.equal(slow.reason, "model_slow");
});

test("el modelo contesta: ready, aunque EC2 no se pueda consultar", () => {
  assert.equal(gpuStatus({ modelReady: true, now }).state, "ready");
});

test("sin permiso para consultar EC2 y sin arranque reciente: unknown", () => {
  assert.equal(gpuStatus({ modelReady: false, now }).state, "unknown");
});

test("se está apagando: stopping", () => {
  assert.equal(gpuStatus({ instance: { state: "stopping" }, modelReady: false, now }).state, "stopping");
});

test("awsReason clasifica errores de AWS", () => {
  assert.equal(awsReason("InsufficientInstanceCapacity"), "aws_capacity");
  assert.equal(awsReason("UnauthorizedOperation"), "aws_permission");
  assert.equal(awsReason("IncorrectInstanceState"), "aws_error");
});

test("Ec2GpuWaker guarda el error de StartInstances y lee el estado de EC2 con caché", async () => {
  let describes = 0;
  const launched = ago(30);
  const waker = new Ec2GpuWaker("i-0123456789abcdef0", "us-east-2", undefined, {
    send: async (command) => {
      if ("InstanceIds" in command.input && command.constructor.name === "StartInstancesCommand") {
        const error = new Error("sin capacidad");
        error.name = "InsufficientInstanceCapacity";
        throw error;
      }
      describes++;
      return { Reservations: [{ Instances: [{ State: { Name: "pending" }, LaunchTime: launched }] }] };
    },
  }, 30_000, () => now.getTime());
  waker.wake();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(waker.lastStart?.error, "InsufficientInstanceCapacity");
  assert.deepEqual(await waker.describe(), { state: "pending", launchedAt: launched });
  await waker.describe();
  assert.equal(describes, 1);
});
