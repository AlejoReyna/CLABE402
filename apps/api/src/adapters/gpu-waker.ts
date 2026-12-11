import { DescribeInstancesCommand, EC2Client, StartInstancesCommand } from "@aws-sdk/client-ec2";
import type { InstanceState } from "../domain/gpu-status.js";
import type { ChatRequest, LlmProvider } from "../ports/services.js";

export interface Ec2Starter {
  send(command: StartInstancesCommand | DescribeInstancesCommand): Promise<unknown>;
}

export type InstanceSnapshot = { state: InstanceState; launchedAt?: Date };

/**
 * Prende la EC2 de la GPU propia cuando el gateway la necesita (bajo demanda).
 * StartInstances sobre una instancia ya prendida no hace nada, así que repetirlo es seguro;
 * aun así se limita a una llamada cada `throttleMs`. La instancia se apaga sola por inactividad.
 */
export class Ec2GpuWaker {
  private lastCall = 0;
  private readonly client: Ec2Starter;
  /** Último StartInstances, con el nombre del error de AWS si falló (para el estado público de la GPU). */
  lastStart?: { at: Date; error?: string };
  private described?: { at: number; value: Promise<InstanceSnapshot | undefined> };

  constructor(
    private readonly instanceId: string,
    region: string,
    credentials?: { accessKeyId: string; secretAccessKey: string },
    client?: Ec2Starter,
    private readonly throttleMs = 30_000,
    private readonly now = () => Date.now(),
  ) {
    this.client = client ?? new EC2Client({ region, ...(credentials ? { credentials } : {}) });
  }

  wake(): void {
    const now = this.now();
    if (now - this.lastCall < this.throttleMs) return;
    this.lastCall = now;
    const attempt: { at: Date; error?: string } = { at: new Date(now) };
    this.lastStart = attempt;
    this.described = undefined;
    this.client.send(new StartInstancesCommand({ InstanceIds: [this.instanceId] })).then(
      () => console.log("GPU: StartInstances enviado a", this.instanceId),
      (error: unknown) => {
        attempt.error = error instanceof Error ? error.name : "UnknownError";
        console.warn("GPU: StartInstances falló:", attempt.error);
      },
    );
  }

  /**
   * Estado de la instancia según EC2 (necesita ec2:DescribeInstances). Se guarda `cacheMs` para que
   * muchos chats abiertos no multipliquen las llamadas a AWS. undefined si no se pudo consultar.
   */
  describe(cacheMs = 10_000): Promise<InstanceSnapshot | undefined> {
    const now = this.now();
    if (this.described && now - this.described.at < cacheMs) return this.described.value;
    const value = this.client.send(new DescribeInstancesCommand({ InstanceIds: [this.instanceId] })).then(
      (output) => {
        const instance = (output as { Reservations?: { Instances?: { State?: { Name?: string }; LaunchTime?: Date }[] }[] })
          .Reservations?.[0]?.Instances?.[0];
        const state = instance?.State?.Name as InstanceState | undefined;
        return state ? { state, launchedAt: instance?.LaunchTime } : undefined;
      },
      (error: unknown) => {
        console.warn("GPU: DescribeInstances falló:", error instanceof Error ? error.name : "error desconocido");
        return undefined;
      },
    );
    this.described = { at: now, value };
    return value;
  }
}

interface WarmableProvider extends LlmProvider {
  warmup(timeoutMs?: number): Promise<boolean>;
}

/**
 * Envuelve al proveedor vLLM. Con la instancia detenida su IP no contesta y un fetch normal
 * esperaría hasta UPSTREAM_TIMEOUT_MS; por eso, si no hubo respuestas recientes, primero se
 * sondea /models con un timeout corto. Si no responde, se prende la GPU y se contesta 503 al
 * momento (el chat lo muestra como "la GPU está arrancando, reintenta").
 */
export class WakingProvider implements LlmProvider {
  private lastOk = 0;

  constructor(
    private readonly inner: WarmableProvider,
    private readonly waker: Pick<Ec2GpuWaker, "wake"> & { lastStart?: { at: Date } },
    private readonly probeTimeoutMs = 3_000,
    private readonly freshMs = 60_000,
    private readonly now = () => Date.now(),
    /** Asked before a cold start; false leaves the GPU off (domain/wake-guard.ts). */
    private readonly mayWake: () => Promise<boolean> = async () => true,
    /** A start sent this recently is still under way: more requests join it and don't count as a new start. */
    private readonly startingMs = 6 * 60_000,
  ) {}

  /** Starts the GPU unless the requester is over its cap. True when a start was sent or is under way. */
  private async wake() {
    const started = this.waker.lastStart?.at.getTime();
    if (started !== undefined && this.now() - started < this.startingMs) {
      this.waker.wake();
      return true;
    }
    if (!await this.mayWake()) return false;
    this.waker.wake();
    return true;
  }

  async complete(request: ChatRequest, upstreamModel: string, maxTokens: number, signal?: AbortSignal) {
    if (this.now() - this.lastOk > this.freshMs) {
      if (!await this.inner.warmup(this.probeTimeoutMs)) {
        const waking = await this.wake();
        // The header tells the chat gateway the GPU stays off (wake cap), not that it is starting.
        return new Response(null, { status: 503, headers: waking ? {} : { "X-Gpu-Wake": "limited" } });
      }
      this.lastOk = this.now();
    }
    try {
      const response = await this.inner.complete(request, upstreamModel, maxTokens, signal);
      if ([502, 503, 504].includes(response.status)) await this.wake();
      else this.lastOk = this.now();
      return response;
    } catch (error) {
      if (!signal?.aborted) await this.wake();
      throw error;
    }
  }

  async warmup(timeoutMs?: number) {
    const ready = await this.inner.warmup(timeoutMs);
    if (ready) this.lastOk = this.now();
    else await this.wake();
    return ready;
  }
}
