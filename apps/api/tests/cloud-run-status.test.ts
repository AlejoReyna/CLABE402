import { test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { cloudRunGpuStatus, cloudRunServiceFromUrl } from "../src/domain/cloud-run-status.js";
import { AwsFederatedToken, CloudRunStatusReader, ServiceAccountToken, parseServiceAccount, parseWorkloadIdentityConfig } from "../src/adapters/cloud-run-status.js";
import { auditGpuSource } from "../src/application/audit-gpu.js";

const now = new Date("2026-12-16T23:00:00Z");
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
const target = { provider: "Google Cloud Run", gpu: "NVIDIA RTX PRO 6000 (½) 48 GB", region: "us-central1", service: "clabe402-mini", model: "gemma-4-26b" };
const seen = { serviceReady: true, minInstances: 0, instances: 0, now };

test("Cloud Run en cero y sin tráfico: off, con el proveedor y el modelo", () => {
  const status = cloudRunGpuStatus(target, seen);
  assert.equal(status.state, "off");
  assert.equal(status.provider, "Google Cloud Run");
  assert.equal(status.model, "gemma-4-26b");
  assert.equal(status.instances, 0);
});

test("una instancia y el modelo contestó hace poco: ready", () => {
  const status = cloudRunGpuStatus(target, { ...seen, instances: 1, instancesSince: ago(600), lastAnswerAt: ago(30) });
  assert.equal(status.state, "ready");
  assert.equal(status.since, ago(600).toISOString());
});

test("la métrica aún dice 0 pero el modelo acaba de contestar: ready (la métrica va atrasada)", () => {
  assert.equal(cloudRunGpuStatus(target, { ...seen, lastAnswerAt: ago(40) }).state, "ready");
});

test("instancia nueva con mínimo 0 y sin respuesta aún: loading (arranque en frío)", () => {
  assert.equal(cloudRunGpuStatus(target, { ...seen, instances: 1, instancesSince: ago(120) }).state, "loading");
});

test("instancia arriba sin respuestas buenas y con errores 5xx recientes: stuck por model_slow", () => {
  const status = cloudRunGpuStatus(target, { ...seen, instances: 1, instancesSince: ago(20 * 60), lastFailedAt: ago(90) });
  assert.equal(status.state, "stuck");
  assert.equal(status.reason, "model_slow");
});

test("instancia arriba más de lo que Cloud Run guarda una ociosa, sin peticiones: la sostiene un mínimo, ready", () => {
  // Producción el 16 dic: el gateway recién desplegado no había visto respuestas y no se pudo leer el mínimo.
  const status = cloudRunGpuStatus(target, { ...seen, minInstances: null, instances: 1, instancesSince: ago(30 * 60), error: "cloud_run_http_403" });
  assert.equal(status.state, "ready");
  assert.equal(status.read_error, "cloud_run_http_403");
  assert.equal(cloudRunGpuStatus(target, { ...seen, instances: 1, instancesSince: ago(14 * 60) }).state, "loading");
});

test("contestó a otro cliente (Cloud Monitoring 2xx) aunque no por este gateway: ready", () => {
  const status = cloudRunGpuStatus(target, { ...seen, instances: 1, instancesSince: ago(14 * 60), lastServedAt: ago(5 * 60), lastFailedAt: ago(10 * 60) });
  assert.equal(status.state, "ready");
});

test("mínimo de instancias en 1 (ventana del jurado): ready aunque nadie haya escrito", () => {
  assert.equal(cloudRunGpuStatus(target, { ...seen, minInstances: 1, instances: 1 }).state, "ready");
  assert.equal(cloudRunGpuStatus(target, { ...seen, minInstances: 1, instances: 0 }).state, "starting");
});

test("servicio no sano en Cloud Run: stuck con la razón", () => {
  const status = cloudRunGpuStatus(target, { ...seen, serviceReady: false });
  assert.equal(status.state, "stuck");
  assert.equal(status.reason, "cloud_run_not_ready");
});

test("sin acceso de lectura a Google: unknown, o ready si el modelo contestó hace poco", () => {
  const blind = { serviceReady: null, minInstances: null, instances: null, error: "sin_credenciales", now };
  const status = cloudRunGpuStatus(target, blind);
  assert.equal(status.state, "unknown");
  assert.equal(status.reason, "cloud_permission");
  assert.equal(cloudRunGpuStatus(target, { ...blind, lastAnswerAt: ago(300) }).state, "ready");
});

test("el servicio se deduce de la URL determinista de Cloud Run", () => {
  assert.equal(cloudRunServiceFromUrl("https://clabe402-mini-123456789012.us-central1.run.app/v1"),
    "projects/123456789012/locations/us-central1/services/clabe402-mini");
  assert.equal(cloudRunServiceFromUrl("https://clabe402-mini-abc123-uc.a.run.app/v1"), undefined);
  assert.equal(cloudRunServiceFromUrl("https://example.com/v1"), undefined);
});

function fakeGoogle(responses: { service?: unknown; series?: unknown; requests?: unknown; serviceStatus?: number }) {
  const calls: string[] = [];
  const impl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push((init?.method ?? "GET") + " " + url.split("?")[0]);
    if (url === "https://oauth2.googleapis.com/token") {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("grant_type"), "urn:ietf:params:oauth:grant-type:jwt-bearer");
      assert.equal(body.get("assertion")!.split(".").length, 3);
      // The Cloud Run Admin API refuses cloud-platform.read-only: the token must carry cloud-platform.
      const claims = JSON.parse(Buffer.from(body.get("assertion")!.split(".")[1]!, "base64url").toString());
      assert.equal(claims.scope, "https://www.googleapis.com/auth/cloud-platform");
      return Response.json({ access_token: "ya29.test", expires_in: 3600 });
    }
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer ya29.test");
    if (url.startsWith("https://run.googleapis.com/v2/")) {
      return responses.serviceStatus ? new Response("no", { status: responses.serviceStatus }) : Response.json(responses.service);
    }
    if (url.startsWith("https://monitoring.googleapis.com/v3/")) {
      const params = new URL(url).searchParams;
      if (/request_count/.test(params.get("filter")!)) {
        assert.equal(params.get("aggregation.groupByFields"), "metric.label.response_code_class");
        return Response.json(responses.requests ?? {});
      }
      assert.match(params.get("filter")!, /container\/instance_count/);
      assert.match(params.get("filter")!, /service_name="clabe402-mini"/);
      assert.ok(params.get("interval.startTime") && params.get("interval.endTime"));
      return Response.json(responses.series);
    }
    throw new Error("unexpected fetch " + url);
  }) as typeof fetch;
  return { calls, impl };
}

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = parseServiceAccount(JSON.stringify({
  type: "service_account", client_email: "clabe402-audit@proyecto.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(), token_uri: "https://oauth2.googleapis.com/token",
}))!;
const service = "projects/123456789012/locations/us-central1/services/clabe402-mini";

test("el lector solo habla con las APIs de Google (nunca con la URL del modelo) y suma las instancias", async () => {
  const google = fakeGoogle({
    service: { terminalCondition: { type: "Ready", state: "CONDITION_SUCCEEDED" }, template: { scaling: { minInstanceCount: 0 } } },
    series: { timeSeries: [{ points: [
      { interval: { endTime: ago(60).toISOString() }, value: { int64Value: "1" } },
      { interval: { endTime: ago(120).toISOString() }, value: { int64Value: "1" } },
      { interval: { endTime: ago(180).toISOString() }, value: { int64Value: "0" } },
    ] }] },
    requests: { timeSeries: [
      { metric: { labels: { response_code_class: "2xx" } }, points: [
        { interval: { endTime: ago(120).toISOString() }, value: { int64Value: "3" } },
        { interval: { endTime: ago(60).toISOString() }, value: { int64Value: "0" } },
      ] },
      { metric: { labels: { response_code_class: "5xx" } }, points: [{ interval: { endTime: ago(600).toISOString() }, value: { int64Value: "1" } }] },
    ] },
  });
  const reader = new CloudRunStatusReader(service, new ServiceAccountToken(account, google.impl, () => now.getTime()), google.impl, () => now.getTime());
  const snapshot = await reader.read();
  assert.deepEqual(snapshot, {
    serviceReady: true, minInstances: 0, instances: 1, instancesSince: ago(120), lastServedAt: ago(120), lastFailedAt: ago(600),
  });
  assert.ok(google.calls.every((call) => !call.includes("run.app")));
  await reader.read(); // cached: no second round trip
  assert.equal(google.calls.length, 4);
});

test("sin puntos recientes de la métrica: cero instancias", async () => {
  const google = fakeGoogle({
    service: { conditions: [{ type: "Ready", state: "CONDITION_SUCCEEDED" }] },
    series: {},
  });
  const snapshot = await new CloudRunStatusReader(service, new ServiceAccountToken(account, google.impl, () => now.getTime()), google.impl, () => now.getTime()).read();
  assert.equal(snapshot.instances, 0);
});

test("Google responde 403: el estado queda sin dato y dice por qué", async () => {
  const google = fakeGoogle({ serviceStatus: 403, series: {} });
  const snapshot = await new CloudRunStatusReader(service, new ServiceAccountToken(account, google.impl, () => now.getTime()), google.impl, () => now.getTime()).read();
  assert.equal(snapshot.serviceReady, null);
  assert.equal(snapshot.error, "cloud_run_http_403");
});

test("sin llave de cuenta de servicio no se llama a nada", async () => {
  const google = fakeGoogle({});
  const snapshot = await new CloudRunStatusReader(service, undefined, google.impl).read();
  assert.equal(snapshot.error, "sin_credenciales");
  assert.equal(google.calls.length, 0);
});

test("la llave también se acepta en base64", () => {
  const json = JSON.stringify({ client_email: account.client_email, private_key: account.private_key });
  assert.equal(parseServiceAccount(Buffer.from(json).toString("base64"))?.client_email, account.client_email);
  assert.throws(() => parseServiceAccount("{\"client_email\":\"x\"}"), /GCP_SERVICE_ACCOUNT_JSON/);
});

const wif = {
  type: "external_account",
  audience: "//iam.googleapis.com/projects/297656079776/locations/global/workloadIdentityPools/clabe402-aws/providers/aws",
  subject_token_type: "urn:ietf:params:aws:token-type:aws4_request",
  token_url: "https://sts.googleapis.com/v1/token",
  service_account_impersonation_url: "https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/clabe402-auditoria@p.iam.gserviceaccount.com:generateAccessToken",
  credential_source: { environment_id: "aws1", region_url: "http://169.254.169.254/latest/meta-data/placement/availability-zone", url: "http://169.254.169.254/latest/meta-data/iam/security-credentials", regional_cred_verification_url: "https://sts.{region}.amazonaws.com?Action=GetCallerIdentity&Version=2011-06-15" },
};

test("sin llave JSON: la configuración de federación con AWS se acepta (JSON o base64) y se rechaza si no es de un pool", () => {
  assert.equal(parseWorkloadIdentityConfig(undefined), undefined);
  assert.equal(parseWorkloadIdentityConfig("  "), undefined);
  assert.equal(parseWorkloadIdentityConfig(JSON.stringify(wif))?.audience, wif.audience);
  assert.equal(parseWorkloadIdentityConfig(Buffer.from(JSON.stringify(wif)).toString("base64"))?.type, "external_account");
  assert.throws(() => parseWorkloadIdentityConfig(JSON.stringify({ ...wif, audience: "x" })), /GCP_WIF_CONFIG/);
  assert.throws(() => parseWorkloadIdentityConfig("{no"), /GCP_WIF_CONFIG/);
  // Uses the gateway's own keys, never the instance metadata server (Lightsail has none for us).
  assert.ok(new AwsFederatedToken(wif, { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "secret", region: "us-east-2" }));
});

const gemma = {
  extra: { id: "gemma-4-26b", baseUrl: "https://clabe402-mini-123456789012.us-central1.run.app/v1", gpu: "NVIDIA RTX PRO 6000 (½) 48 GB" },
  client: { lastAnswerAt: ago(20) },
};

test("la auditoría lee la GPU de Cloud Run y no la de EC2 cuando hay un modelo en Cloud Run", async () => {
  let ec2Reads = 0;
  const read = auditGpuSource({
    extras: [gemma], defaultModel: "gemma-4-26b",
    ec2: { read: async () => { ec2Reads++; return { state: "off", since: null, normal_seconds: 150, checked_at: now.toISOString() }; },
      provider: "AWS EC2", model: "qwen3.6-35b-a3b" },
    reader: (name) => {
      assert.equal(name, service);
      return { read: async () => ({ serviceReady: true, minInstances: 0, instances: 1, instancesSince: ago(300) }) };
    },
    now: () => now,
  })!;
  const status = await read();
  assert.equal(status.state, "ready");
  assert.equal(status.provider, "Google Cloud Run");
  assert.equal(status.model, "gemma-4-26b");
  assert.equal(status.service, "clabe402-mini");
  assert.equal(status.region, "us-central1");
  assert.equal(ec2Reads, 0);
});

test("sin modelos en Cloud Run, la auditoría sigue leyendo la EC2", async () => {
  const read = auditGpuSource({
    extras: [],
    ec2: { read: async () => ({ state: "off", since: null, normal_seconds: 150, checked_at: now.toISOString() }),
      provider: "AWS EC2", gpu: "NVIDIA L40S 48 GB", model: "qwen3.6-35b-a3b" },
  })!;
  const status = await read();
  assert.equal(status.state, "off");
  assert.equal(status.provider, "AWS EC2");
});

test("URL antigua de Cloud Run sin GPU_CLOUD_RUN_SERVICE: Cloud Run igual, sin dato de Google", async () => {
  const read = auditGpuSource({
    extras: [{ extra: { id: "gemma-4-26b", baseUrl: "https://clabe402-mini-abc-uc.a.run.app/v1" }, client: {} }], now: () => now,
  })!;
  const status = await read();
  assert.equal(status.provider, "Google Cloud Run");
  assert.equal(status.state, "unknown");
});
