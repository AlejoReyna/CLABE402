import { CloudRunStatusReader } from "../adapters/cloud-run-status.js";
import type { CloudRunSnapshot, GoogleTokenSource } from "../adapters/cloud-run-status.js";
import { cloudRunGpuStatus, cloudRunServiceFromUrl, isCloudRunUrl } from "../domain/cloud-run-status.js";
import type { GpuStatus } from "../domain/gpu-status.js";
import type { AuditGpuStatus } from "../http/audit.js";

type ExtraOnCloudRun = {
  extra: { id: string; baseUrl: string; provider?: string; gpu?: string; region?: string };
  client: { lastAnswerAt?: Date };
};

export type AuditGpuOptions = {
  extras: ExtraOnCloudRun[];
  /** CHAT_DEFAULT_MODEL: if it is a Cloud Run model, that is the GPU the jury sees. */
  defaultModel?: string;
  /** GPU_CLOUD_RUN_SERVICE (projects/P/locations/R/services/S); otherwise taken from the model's run.app URL. */
  service?: string;
  /** Google credentials: a service-account key or federation with the gateway's AWS keys. */
  auth?: GoogleTokenSource;
  /** The EC2 GPU, used only when no model runs on Cloud Run. */
  ec2?: { read: () => Promise<GpuStatus>; provider?: string; gpu?: string; model: string };
  reader?: (service: string) => { read(): Promise<CloudRunSnapshot> };
  now?: () => Date;
};

/**
 * What the jury's Estado tab reads as "the GPU": the Google Cloud Run one when a catalog model runs there (production
 * since 15 dic), else the EC2 one. Read-only: it never calls the model's URL nor starts an instance.
 */
export function auditGpuSource(options: AuditGpuOptions): (() => Promise<AuditGpuStatus>) | undefined {
  const { extras, defaultModel, auth, ec2, now = () => new Date() } = options;
  const onCloudRun = extras.filter(({ extra }) => isCloudRunUrl(extra.baseUrl) || Boolean(options.service));
  const target = onCloudRun.find(({ extra }) => extra.id === defaultModel) ?? onCloudRun[0];
  if (target) {
    const { extra, client } = target;
    const service = options.service ?? cloudRunServiceFromUrl(extra.baseUrl);
    if (!service) console.warn("Auditoría: la URL de", extra.id, "no dice el proyecto de Cloud Run; define GPU_CLOUD_RUN_SERVICE");
    const reader = service
      ? (options.reader ?? ((name: string) => new CloudRunStatusReader(name, auth)))(service)
      : undefined;
    const display = {
      provider: extra.provider ?? "Google Cloud Run",
      ...(extra.gpu ? { gpu: extra.gpu } : {}),
      ...(extra.region ?? regionOf(service) ? { region: extra.region ?? regionOf(service)! } : {}),
      ...(service ? { service: service.split("/").pop()! } : {}),
      model: extra.id,
    };
    return async () => {
      const snapshot: CloudRunSnapshot = reader
        ? await reader.read()
        : { serviceReady: null, minInstances: null, instances: null, error: "sin_servicio" };
      return cloudRunGpuStatus(display, {
        ...snapshot,
        ...(client.lastAnswerAt ? { lastAnswerAt: client.lastAnswerAt } : {}),
        now: now(),
      });
    };
  }
  if (!ec2) return undefined;
  return async () => ({
    ...await ec2.read(),
    ...(ec2.provider ? { provider: ec2.provider } : {}),
    ...(ec2.gpu ? { gpu: ec2.gpu } : {}),
    model: ec2.model,
  });
}

function regionOf(service: string | undefined) {
  return service ? /\/locations\/([^/]+)\//.exec(service)?.[1] : undefined;
}
