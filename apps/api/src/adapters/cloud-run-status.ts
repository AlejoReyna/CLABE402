import { createSign } from "node:crypto";
import { AwsClient } from "google-auth-library";
import { z } from "zod";

/**
 * Lee, en solo lectura, el servicio de Google Cloud Run donde corre la GPU (API de Cloud Run v2) y cuántas instancias
 * tiene (Cloud Monitoring, run.googleapis.com/container/instance_count). Nunca llama a la URL del servicio: eso lo
 * encendería. Necesita una cuenta de servicio con roles/run.viewer y roles/monitoring.viewer.
 */

const serviceAccountSchema = z.object({
  client_email: z.string().email(),
  private_key: z.string().includes("PRIVATE KEY"),
  token_uri: z.string().url().default("https://oauth2.googleapis.com/token"),
});
export type ServiceAccount = z.infer<typeof serviceAccountSchema>;

/** Acepta la llave JSON tal cual o en base64 (más cómoda en una variable de entorno de una sola línea). */
export function parseServiceAccount(raw: string | undefined): ServiceAccount | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  const json = text.startsWith("{") ? text : Buffer.from(text, "base64").toString("utf8");
  let parsed: unknown;
  try { parsed = JSON.parse(json); } catch { throw new Error("Configuración inválida: GCP_SERVICE_ACCOUNT_JSON no es JSON"); }
  const account = serviceAccountSchema.safeParse(parsed);
  if (!account.success) throw new Error("Configuración inválida: GCP_SERVICE_ACCOUNT_JSON");
  return account.data;
}

const SCOPES = [
  "https://www.googleapis.com/auth/cloud-platform.read-only",
  "https://www.googleapis.com/auth/monitoring.read",
].join(" ");

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

type Fetch = typeof fetch;

export type CloudRunSnapshot = {
  serviceReady: boolean | null;
  minInstances: number | null;
  instances: number | null;
  instancesSince?: Date;
  error?: string;
};

/** Gives the reader a Google access token. */
export interface GoogleTokenSource { token(): Promise<string> }

export class CloudRunStatusReader {
  private cached?: { at: number; value: Promise<CloudRunSnapshot> };
  /** projects/P/locations/R/services/S */
  private readonly project: string;
  private readonly serviceId: string;

  constructor(
    private readonly service: string,
    private readonly auth: GoogleTokenSource | undefined,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now = () => Date.now(),
    private readonly cacheMs = 15_000,
  ) {
    const match = /^projects\/([^/]+)\/locations\/([^/]+)\/services\/([^/]+)$/.exec(service);
    if (!match) throw new Error("Configuración inválida: GPU_CLOUD_RUN_SERVICE");
    this.project = match[1]!;
    this.serviceId = match[3]!;
  }

  /** Se guarda `cacheMs` para que varias pestañas del jurado hagan una sola consulta a Google. */
  read(): Promise<CloudRunSnapshot> {
    const now = this.now();
    if (this.cached && now - this.cached.at < this.cacheMs) return this.cached.value;
    const value = this.readNow().catch((error: unknown): CloudRunSnapshot => {
      const message = error instanceof Error ? error.message : String(error);
      console.warn("Cloud Run: no se pudo leer el estado:", message);
      return { serviceReady: null, minInstances: null, instances: null, error: message.startsWith("token") ? "token_de_google" : "error_de_red" };
    });
    this.cached = { at: now, value };
    return value;
  }

  private async readNow(): Promise<CloudRunSnapshot> {
    if (!this.auth) return { serviceReady: null, minInstances: null, instances: null, error: "sin_credenciales" };
    const token = await this.auth.token();
    const [service, instances] = await Promise.all([this.describeService(token), this.instanceCount(token)]);
    const error = service.error ?? instances.error;
    return {
      serviceReady: service.ready, minInstances: service.minInstances, instances: instances.count,
      ...(instances.since ? { instancesSince: instances.since } : {}),
      ...(error ? { error } : {}),
    };
  }

  private async describeService(token: string): Promise<{ ready: boolean | null; minInstances: number | null; error?: string }> {
    const res = await this.fetchImpl(`https://run.googleapis.com/v2/${this.service}`, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { ready: null, minInstances: null, error: "cloud_run_http_" + res.status };
    }
    const body = await res.json() as {
      scaling?: { minInstanceCount?: number };
      template?: { scaling?: { minInstanceCount?: number } };
      terminalCondition?: { type?: string; state?: string };
      conditions?: { type?: string; state?: string }[];
    };
    const ready = body.terminalCondition?.type === "Ready" ? body.terminalCondition
      : body.conditions?.find((c) => c.type === "Ready");
    // El mínimo puede estar en el servicio (scaling) o en la plantilla de la revisión; cuenta el mayor.
    const mins = [body.scaling?.minInstanceCount, body.template?.scaling?.minInstanceCount].filter((v): v is number => typeof v === "number");
    return {
      ready: !ready?.state ? null : ready.state === "CONDITION_SUCCEEDED" ? true
        : ready.state === "CONDITION_RECONCILING" || ready.state === "CONDITION_PENDING" ? null : false,
      minInstances: mins.length ? Math.max(...mins) : 0,
    };
  }

  /** Suma de instancias (activas + ociosas, todas las revisiones) por minuto en la última media hora. */
  private async instanceCount(token: string): Promise<{ count: number | null; since?: Date; error?: string }> {
    const end = new Date(this.now());
    const start = new Date(end.getTime() - 30 * 60_000);
    const params = new URLSearchParams({
      filter: `metric.type="run.googleapis.com/container/instance_count" AND resource.type="cloud_run_revision" `
        + `AND resource.labels.service_name="${this.serviceId}"`,
      "interval.startTime": start.toISOString(),
      "interval.endTime": end.toISOString(),
      "aggregation.alignmentPeriod": "60s",
      "aggregation.perSeriesAligner": "ALIGN_MAX",
      "aggregation.crossSeriesReducer": "REDUCE_SUM",
    });
    const res = await this.fetchImpl(`https://monitoring.googleapis.com/v3/projects/${this.project}/timeSeries?${params}`, {
      headers: { Authorization: "Bearer " + token }, redirect: "error", signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      return { count: null, error: "monitoring_http_" + res.status };
    }
    const body = await res.json() as {
      timeSeries?: { points?: { interval?: { endTime?: string }; value?: { int64Value?: string; doubleValue?: number } }[] }[];
    };
    const points = (body.timeSeries?.[0]?.points ?? [])
      .map((p) => ({ at: new Date(p.interval?.endTime ?? 0), value: Number(p.value?.int64Value ?? p.value?.doubleValue ?? 0) }))
      .filter((p) => !Number.isNaN(p.at.getTime()) && p.at.getTime() > 0)
      .sort((a, b) => b.at.getTime() - a.at.getTime());
    const latest = points[0];
    // Sin puntos recientes = el servicio está en cero (Cloud Run no publica la serie mientras no hay instancias).
    if (!latest || end.getTime() - latest.at.getTime() > 5 * 60_000 || latest.value <= 0) return { count: 0 };
    let since = latest.at;
    for (const point of points) {
      if (point.value <= 0) break;
      since = point.at;
    }
    // Si la serie entera tiene instancias, solo se sabe que lleva al menos media hora.
    return { count: latest.value, since };
  }
}

/** Token from a service-account JSON key (signed JWT, exchanged at Google's token endpoint). */
export class ServiceAccountToken implements GoogleTokenSource {
  private cached?: { value: string; expiresAt: number };
  constructor(
    private readonly account: ServiceAccount,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now = () => Date.now(),
  ) {}

  async token(): Promise<string> {
    const now = this.now();
    if (this.cached && this.cached.expiresAt - 60_000 > now) return this.cached.value;
    const account = this.account;
    const iat = Math.floor(now / 1000);
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claims = b64url(JSON.stringify({ iss: account.client_email, scope: SCOPES, aud: account.token_uri, iat, exp: iat + 3600 }));
    const signature = createSign("RSA-SHA256").update(header + "." + claims).sign(account.private_key);
    const res = await this.fetchImpl(account.token_uri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: header + "." + claims + "." + b64url(signature),
      }),
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error("token de Google: HTTP " + res.status);
    }
    const body = await res.json() as { access_token?: string; expires_in?: number };
    if (!body.access_token) throw new Error("token de Google sin access_token");
    this.cached = { value: body.access_token, expiresAt: now + (body.expires_in ?? 3600) * 1000 };
    return body.access_token;
  }
}

/**
 * Keyless option (Workload Identity Federation with AWS): the gateway's own AWS keys sign a GetCallerIdentity
 * request, Google trades it for a token and impersonates the read-only service account. For organizations that
 * forbid service-account keys (constraints/iam.disableServiceAccountKeyCreation). `config` is the JSON from
 * `gcloud iam workload-identity-pools create-cred-config ... --aws`; it holds no secret.
 */
export class AwsFederatedToken implements GoogleTokenSource {
  private readonly client: AwsClient;
  constructor(config: Record<string, unknown>, aws: { accessKeyId: string; secretAccessKey: string; region: string }) {
    const { credential_source: _source, ...rest } = config;
    this.client = new AwsClient({
      ...(rest as unknown as ConstructorParameters<typeof AwsClient>[0]),
      aws_security_credentials_supplier: {
        getAwsRegion: async () => aws.region,
        getAwsSecurityCredentials: async () => ({ accessKeyId: aws.accessKeyId, secretAccessKey: aws.secretAccessKey }),
      },
    });
    this.client.scopes = SCOPES.split(" ");
  }

  async token(): Promise<string> {
    const { token } = await this.client.getAccessToken();
    if (!token) throw new Error("token de Google (federación con AWS) vacío");
    return token;
  }
}

/** The JSON from create-cred-config, checked enough to fail with a clear name instead of deep inside the library. */
export function parseWorkloadIdentityConfig(raw: string | undefined): Record<string, unknown> | undefined {
  const text = raw?.trim();
  if (!text) return undefined;
  let parsed: unknown;
  try { parsed = JSON.parse(text.startsWith("{") ? text : Buffer.from(text, "base64").toString("utf8")); }
  catch { throw new Error("Configuración inválida: GCP_WIF_CONFIG no es JSON"); }
  const shape = z.object({ type: z.literal("external_account"), audience: z.string().includes("workloadIdentityPools") })
    .passthrough().safeParse(parsed);
  if (!shape.success) throw new Error("Configuración inválida: GCP_WIF_CONFIG");
  return shape.data;
}
