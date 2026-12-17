/**
 * Estado de la GPU de Google Cloud Run (p. ej. `clabe402-mini`, media RTX PRO 6000 con Gemma) para la vista del
 * jurado. Función pura: recibe lo que dijo la API de Cloud Run (servicio y mínimo de instancias), lo que dijo Cloud
 * Monitoring (instancias que existen) y cuándo contestó ese modelo por última vez a través del gateway, y decide qué
 * mostrar. Nunca manda nada al servicio: una petición a un Cloud Run en cero lo enciende (y cobra).
 */
import { NORMAL_START_SECONDS, STUCK_AFTER_SECONDS } from "./gpu-status.js";
import type { GpuStatus } from "./gpu-status.js";

/** Lo que el gateway sabe del servicio de Cloud Run; null en un campo = no se pudo leer. */
export interface CloudRunObservation {
  /** Condición Ready del servicio (última revisión sana). null = sin permiso o sin credenciales. */
  serviceReady: boolean | null;
  /** Mínimo de instancias configurado (0 = escala a cero). */
  minInstances: number | null;
  /** Instancias que existen según Cloud Monitoring (container/instance_count, con ~1–3 min de retraso). */
  instances: number | null;
  /** Desde cuándo Cloud Monitoring ve instancias, si se sabe. */
  instancesSince?: Date;
  /** Última respuesta correcta de ese modelo a través del gateway. */
  lastAnswerAt?: Date;
  /** Último minuto en que el servicio contestó 2xx a cualquiera (Cloud Monitoring, request_count). */
  lastServedAt?: Date;
  /** Último minuto en que contestó 5xx. */
  lastFailedAt?: Date;
  /** Razón corta si la API de Google no contestó (sin_credenciales, http_403…). */
  error?: string;
  now: Date;
}

/** Datos fijos de la GPU que se muestran junto al estado. */
export interface CloudRunTarget {
  provider: string;
  gpu?: string;
  region?: string;
  service?: string;
  /** Id público del modelo que corre en esa GPU. */
  model: string;
}

export type CloudRunGpuStatus = GpuStatus & {
  provider: string;
  gpu: string | null;
  region: string | null;
  service: string | null;
  model: string;
  instances: number | null;
  min_instances: number | null;
  /** Qué parte de Google no se pudo leer (p. ej. cloud_run_http_403), para diagnosticar desde la tarjeta. */
  read_error: string | null;
};

/** Cloud Run conserva una instancia ociosa unos 15 min tras la última petición antes de apagarla. */
export const CLOUD_RUN_IDLE_SECONDS = 15 * 60;
/** Cloud Monitoring publica instance_count con hasta ~3 min de retraso. */
const METRIC_LAG_SECONDS = 3 * 60;
/** Arranque en frío de Gemma en Cloud Run desde cero (~8 min, ver UPSTREAM_EXTRA_TIMEOUT_MS). */
export const CLOUD_RUN_NORMAL_START_SECONDS = Math.max(NORMAL_START_SECONDS, 8 * 60);

const seconds = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 1000;

export function cloudRunGpuStatus(target: CloudRunTarget, observed: CloudRunObservation): CloudRunGpuStatus {
  const { now } = observed;
  const ago = (date?: Date) => date ? seconds(date, now) : Infinity;
  // Contestó hace poco: a través de este gateway o, según Cloud Monitoring, a cualquier cliente.
  const answeredAgo = Math.min(ago(observed.lastAnswerAt), ago(observed.lastServedAt));
  const failedAgo = ago(observed.lastFailedAt);
  const base = {
    normal_seconds: CLOUD_RUN_NORMAL_START_SECONDS,
    checked_at: now.toISOString(),
    provider: target.provider,
    gpu: target.gpu ?? null,
    region: target.region ?? null,
    service: target.service ?? null,
    model: target.model,
    instances: observed.instances,
    min_instances: observed.minInstances,
    read_error: observed.error ?? null,
  };
  const iso = (date?: Date) => date?.toISOString() ?? null;
  const answeredRecently = answeredAgo < CLOUD_RUN_IDLE_SECONDS;

  if (observed.serviceReady === false) {
    return { ...base, state: "stuck", since: null, reason: "cloud_run_not_ready" };
  }

  if (observed.instances === null) {
    // Sin Cloud Monitoring: solo se sabe si el modelo contestó hace poco a través del gateway.
    return answeredRecently
      ? { ...base, state: "ready", since: null }
      : { ...base, state: "unknown", since: null, ...(observed.error ? { reason: "cloud_permission" as const } : {}) };
  }

  if (observed.instances === 0) {
    // La métrica va atrasada: si el modelo acaba de contestar, la instancia existe aunque todavía no aparezca.
    if (answeredAgo < METRIC_LAG_SECONDS) return { ...base, state: "ready", since: null };
    if ((observed.minInstances ?? 0) >= 1) return { ...base, state: "starting", since: null };
    return { ...base, state: "off", since: null };
  }

  // Hay instancia. Con mínimo 0 solo existe porque alguien la pidió: si ya contestó está lista; si no, está
  // cargando el modelo (arranque en frío). Con mínimo ≥ 1 se mantiene encendida a propósito.
  if (answeredRecently || (observed.minInstances ?? 0) >= 1) {
    return { ...base, state: "ready", since: iso(observed.instancesSince) };
  }
  const since = observed.instancesSince;
  const upFor = since ? seconds(since, now) : 0;
  // Errores 5xx recientes sin ninguna respuesta buena después: el modelo no está contestando.
  if (failedAgo < CLOUD_RUN_IDLE_SECONDS && failedAgo < answeredAgo
    && upFor > Math.max(STUCK_AFTER_SECONDS, CLOUD_RUN_NORMAL_START_SECONDS + 4 * 60)) {
    return { ...base, state: "stuck", since: iso(since), reason: "model_slow" };
  }
  // Una instancia que sigue ahí más tiempo del que Cloud Run guarda una ociosa, sin peticiones que la mantengan,
  // la sostiene un mínimo de instancias (aunque no se haya podido leer): está encendida a propósito, no atorada.
  if (upFor > CLOUD_RUN_IDLE_SECONDS + METRIC_LAG_SECONDS) {
    return { ...base, state: "ready", since: iso(since) };
  }
  return { ...base, state: "loading", since: iso(since) };
}

/**
 * Nombre completo del servicio (projects/P/locations/R/services/S) a partir de la URL determinista de Cloud Run,
 * `https://SERVICIO-NUMEROPROYECTO.REGION.run.app/...`. La URL antigua (`SERVICIO-hash-uc.a.run.app`) no trae el
 * proyecto: para ésa hay que dar GPU_CLOUD_RUN_SERVICE.
 */
export function cloudRunServiceFromUrl(url: string): string | undefined {
  let host: string;
  try { host = new URL(url).hostname; } catch { return undefined; }
  const match = /^([a-z][a-z0-9-]*?)-(\d{6,})\.([a-z]+-[a-z]+\d+)\.run\.app$/.exec(host);
  return match ? `projects/${match[2]}/locations/${match[3]}/services/${match[1]}` : undefined;
}

export function isCloudRunUrl(url: string): boolean {
  try { return new URL(url).hostname.endsWith(".run.app"); } catch { return false; }
}
