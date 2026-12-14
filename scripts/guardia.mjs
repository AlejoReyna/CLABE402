// Node >=22. Sin dependencias. Nunca imprime cuerpos, URLs de avisos ni claves.
import { execFile } from "node:child_process";
import { parseArgs, promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const origin = "https://www.clabe402.xyz";
const model = "gemma-4-26b";
const start = Date.parse("2026-12-15T22:00:00-06:00");
const end = Date.parse("2026-12-20T00:00:00-06:00");

export function windowActive(now, plan) {
  if (now < start || now >= end) return false;
  const hour = new Date(now - 6 * 3600000).getUTCHours();
  return plan === "full" || (plan === "day" && (now < start + 4 * 3600000 || hour >= 6));
}

class Fault extends Error {}
function requireOk(ok, reason) {
  if (!ok) throw new Fault(reason);
}

async function get(route, key, body) {
  const response = await fetch(origin + route, {
    redirect: "error", signal: AbortSignal.timeout(body ? 30000 : 9000),
    headers: { ...(key && { Authorization: "Bearer " + key }), ...(body && { "Content-Type": "application/json" }) },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  });
  requireOk(response.status === 200, "HTTP_" + response.status);
  return response;
}

export async function readStream(response) {
  requireOk(response.headers.get("content-type")?.includes("text/event-stream"), "sin_SSE");
  let pending = "", first;
  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (pending + chunk).split("\n");
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") {
        requireOk(first != null, "sin_texto");
        return first;
      }
      const event = JSON.parse(data);
      requireOk(!event.error, "error_SSE");
      if (event.choices?.[0]?.delta?.content?.trim()) first ??= Date.now();
    }
  }
  throw new Fault("sin_DONE");
}

async function measure(service, check) {
  const at = Date.now();
  try {
    const first = await check();
    const ms = (first ?? Date.now()) - at;
    return { service, status: ms > 8000 ? "lento" : "ok", ms };
  } catch (e) {
    return { service, status: e instanceof Fault ? e.message : e.name === "TimeoutError" ? "timeout" : "red_o_formato", ms: Date.now() - at };
  }
}

export async function checks(key, generate, project, expectedMin) {
  const jobs = [
    measure("aws_gateway_db", async () => requireOk((await (await get("/health")).json()).status === "ok", "sin_bd")),
    measure("chat", async () => requireOk(/<title>[^<]*clabe402[^<]*chat/i.test(await (await get("/chat/")).text()), "sin_chat")),
    measure("catalogo", async () => {
      const list = await (await get("/v1/public/chat-models")).json();
      requireOk(list.default === model && list.data.some(m => m.id === model && m.available), "sin_mini");
    }),
  ];
  if (project) jobs.push(measure("gcp_cloud_run", async () => {
    const { stdout } = await promisify(execFile)("gcloud", ["run", "services", "describe", "clabe402-mini",
      "--region=us-central1", "--project=" + project, "--quiet",
      '--format=value(status.conditions[0].type,status.conditions[0].status,metadata.annotations."run.googleapis.com/minScale")'],
      { timeout: 12000 });
    const [type, ready, min] = stdout.trim().split("\t");
    requireOk(type === "Ready" && ready === "True", "revision_no_lista");
    if (expectedMin !== undefined) requireOk(Number(min || 0) === expectedMin, "minimo_incorrecto");
  }));
  if (key) jobs.push(measure("aws_ec2", async () => {
    const gpu = await (await get("/v1/gpu/status", key)).json();
    requireOk(["off", "starting", "loading", "ready", "stopping"].includes(gpu.state), "estado_incierto");
    // During a Mini-only evaluation, EC2 activity deserves a cost check, even if legitimate.
    requireOk(!["starting", "loading", "ready"].includes(gpu.state), "encendida_revisar_gasto");
  }));
  if (generate) jobs.push(measure("gemma_via_gateway", async () => {
    requireOk(key, "sin_clave");
    return readStream(await get("/v1/chat/completions", key, {
      model, messages: [{ role: "user", content: "Responde solo OK." }], max_tokens: 64,
      stream: true, stream_options: { include_usage: true },
    }));
  }));
  return Promise.all(jobs);
}

export function transition(previous, status) {
  if (previous === status || (!previous && status === "ok")) return;
  return status === "ok" ? "recuperado" : "alerta";
}

export async function send(url, event) {
  console.log(JSON.stringify(event));
  if (!url) return true;
  try {
    const r = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(5000),
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(event) });
    if (r.ok) return true;
  } catch {}
  console.error("Fallo de entrega del webhook");
  return false;
}

async function main() {
  const { values: opts } = parseArgs({ options: {
    watch: { type: "boolean" }, probe: { type: "boolean" }, plan: { type: "string" }, test: { type: "boolean" },
  } });
  const { MONITOR_KEY: key, ALERT_WEBHOOK: url } = process.env;
  if (url && !/^https:\/\//i.test(url)) throw Error("El webhook requiere HTTPS");
  if (opts.test) {
    if (!url) throw Error("Falta ALERT_WEBHOOK");
    if (!await send(url, { event: "prueba", service: "guardia" })) process.exitCode = 2;
    return;
  }
  if (opts.plan && !["full", "day"].includes(opts.plan)) throw Error("Plan inválido");
  if (opts.probe && (opts.watch || opts.plan)) throw Error("--probe solo permite una ejecución");
  if ((opts.probe || opts.plan) && !key) throw Error("Falta MONITOR_KEY");
  const states = new Map();
  let next = 0;
  do {
    const now = Date.now();
    const generate = opts.probe || (windowActive(now, opts.plan) && now >= next);
    if (generate) next = now + 300000;
    const expectedMin = opts.plan && now >= start ? Number(windowActive(now, opts.plan)) : undefined;
    const results = await checks(key, generate, process.env.GCP_PROJECT, expectedMin);
    console.log(JSON.stringify({ at: new Date().toISOString(), results }));
    for (const row of results) {
      const event = transition(states.get(row.service), row.status);
      if (event && !await send(url, { event, ...row, at: new Date().toISOString() })) {
        if (!opts.watch) process.exitCode = 2;
        continue;
      }
      states.set(row.service, row.status);
      if (!opts.watch && row.status !== "ok") process.exitCode ||= 1;
    }
    if (!opts.watch || Date.now() >= end) return;
    await sleep(Math.max(1000, now + 60000 - Date.now()));
  } while (true);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
