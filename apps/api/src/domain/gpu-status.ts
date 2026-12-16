/**
 * Estado de la GPU propia, para que el chat muestre siempre si está apagada, arrancando o atorada.
 * Función pura: recibe lo que dijo AWS (estado de la instancia), lo que dijo vLLM (si contesta) y el
 * último intento de prenderla, y decide qué mostrar. No prende nada ni cobra nada.
 */

export type GpuPhase = "off" | "starting" | "loading" | "ready" | "stuck" | "stopping" | "unknown";

export type GpuReason =
  | "aws_capacity" // AWS no tiene máquinas g6e libres en esta zona ahora mismo.
  | "aws_permission" // Las credenciales del gateway no pueden prender la instancia.
  | "aws_error" // AWS rechazó el arranque por otra razón.
  | "machine_not_starting" // Se pidió prenderla y la instancia sigue detenida.
  | "machine_slow" // La instancia lleva demasiado en "pending".
  | "model_slow" // La máquina está prendida pero vLLM no termina de cargar el modelo.
  | "cloud_run_not_ready" // Google Cloud Run dice que el servicio no está sano (revisión fallida).
  | "cloud_permission"; // El gateway no pudo leer Cloud Run / Cloud Monitoring (sin credenciales o sin permiso).

export type InstanceState = "pending" | "running" | "stopping" | "stopped" | "shutting-down" | "terminated";

export interface GpuObservation {
  /** Estado de la instancia según EC2; undefined si no se pudo consultar. */
  instance?: { state: InstanceState; launchedAt?: Date };
  /** true si vLLM contestó /models en este momento. */
  modelReady: boolean;
  /** Último StartInstances que mandó el gateway, con el nombre del error de AWS si falló. */
  lastStart?: { at: Date; error?: string };
  now: Date;
}

export interface GpuStatus {
  state: GpuPhase;
  /** Desde cuándo está en este estado (ISO), si se sabe. */
  since: string | null;
  /** Segundos que suele tardar un arranque completo, para la barra de progreso. */
  normal_seconds: number;
  reason?: GpuReason;
  checked_at: string;
}

/** Un arranque normal (máquina + carga del modelo) tarda alrededor de dos minutos y medio. */
export const NORMAL_START_SECONDS = 150;
/** Pasado esto sin respuesta del modelo, se considera atorada. */
export const STUCK_AFTER_SECONDS = 6 * 60;
/** Tiempo que se le da a AWS para pasar de stopped a pending tras un StartInstances. */
const START_GRACE_SECONDS = 45;

export function awsReason(error: string): GpuReason {
  if (/InsufficientInstanceCapacity|InstanceLimitExceeded|Unsupported/i.test(error)) return "aws_capacity";
  if (/UnauthorizedOperation|AccessDenied|AuthFailure|InvalidClientTokenId|SignatureDoesNotMatch/i.test(error)) {
    return "aws_permission";
  }
  return "aws_error";
}

const seconds = (from: Date, to: Date) => (to.getTime() - from.getTime()) / 1000;

export function gpuStatus({ instance, modelReady, lastStart, now }: GpuObservation): GpuStatus {
  const base = { normal_seconds: NORMAL_START_SECONDS, checked_at: now.toISOString() };
  const iso = (date?: Date) => date?.toISOString() ?? null;
  const recentStart = lastStart && seconds(lastStart.at, now) < STUCK_AFTER_SECONDS ? lastStart : undefined;

  if (modelReady) return { ...base, state: "ready", since: iso(instance?.launchedAt) };

  if (recentStart?.error) {
    return { ...base, state: "stuck", since: iso(recentStart.at), reason: awsReason(recentStart.error) };
  }

  if (!instance) {
    // Sin permiso para consultar EC2: solo se sabe que el modelo no contesta.
    return recentStart
      ? { ...base, state: "starting", since: iso(recentStart.at) }
      : { ...base, state: "unknown", since: null };
  }

  switch (instance.state) {
    case "stopped":
    case "terminated":
      if (recentStart && seconds(recentStart.at, now) > START_GRACE_SECONDS) {
        return { ...base, state: "stuck", since: iso(recentStart.at), reason: "machine_not_starting" };
      }
      return recentStart
        ? { ...base, state: "starting", since: iso(recentStart.at) }
        : { ...base, state: "off", since: null };
    case "stopping":
    case "shutting-down":
      return { ...base, state: "stopping", since: null };
    case "pending": {
      const since = recentStart?.at ?? instance.launchedAt;
      if (since && seconds(since, now) > STUCK_AFTER_SECONDS) {
        return { ...base, state: "stuck", since: iso(since), reason: "machine_slow" };
      }
      return { ...base, state: "starting", since: iso(since) };
    }
    case "running": {
      const since = instance.launchedAt;
      if (since && seconds(since, now) > STUCK_AFTER_SECONDS) {
        return { ...base, state: "stuck", since: iso(since), reason: "model_slow" };
      }
      return { ...base, state: "loading", since: iso(since) };
    }
  }
}
