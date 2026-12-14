import type { Settings } from "../config.js";
import type { GatewaySlice, Measurement } from "../domain/types.js";
import type { Logger } from "../log.js";
import { fixtureGateway, useFixtureMode } from "./fixture.js";

const nd = (): Measurement<number> => ({ value: null, at: null, source: "N/D" });

export class GatewayProvider {
  constructor(private s: Settings, private log: Logger) {}

  async probe(useFixture: boolean, fixtureFile: import("./fixture.js").FixtureState | null): Promise<GatewaySlice> {
    if (useFixture || useFixtureMode(this.s)) {
      return fixtureGateway(this.s, fixtureFile);
    }
    const origin = this.s.GATEWAY_ORIGIN.replace(/\/$/, "");
    const t0 = Date.now();
    let healthOk: boolean | null = null;
    let healthAt: string | null = null;
  let miniListed: boolean | null = null;
  let nanoListed: boolean | null = null;
  let gpuStatusState: string | null = null;
  let gpuStatusAt: string | null = null;
  try {
    const health = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(8_000) });
    healthOk = health.ok;
    healthAt = new Date().toISOString();
  } catch (error) {
    healthOk = false;
    healthAt = new Date().toISOString();
    this.log.debug("Gateway /health falló", { error: String(error) });
  }
  try {
    const models = await fetch(`${origin}/v1/public/chat-models`, {
      signal: AbortSignal.timeout(8_000),
      headers: { Accept: "application/json" },
    });
    if (models.ok) {
      const data = await models.json() as { models?: { id?: string }[] };
      const ids = (data.models ?? []).map((m) => m.id);
      miniListed = ids.includes(this.s.GATEWAY_MINI_MODEL_ID);
      nanoListed = ids.includes(this.s.GATEWAY_NANO_MODEL_ID);
    } else {
      miniListed = null;
      nanoListed = null;
    }
  } catch {
    miniListed = null;
  }
  try {
    const gpu = await fetch(`${origin}/v1/gpu/status`, { signal: AbortSignal.timeout(8_000) });
    if (gpu.ok) {
      const st = await gpu.json() as { state?: string; checked_at?: string };
      gpuStatusState = st.state ?? null;
      gpuStatusAt = st.checked_at ?? new Date().toISOString();
    }
  } catch {
    gpuStatusState = null;
  }
  const latencyMs: Measurement<number> = {
    value: Date.now() - t0,
    at: new Date().toISOString(),
    source: "gateway",
  };
  return {
    healthOk,
    healthAt,
    miniListed,
    nanoListed,
    deploymentMode: this.s.GCP_DEPLOYMENT_MODE,
    latencyMs,
    errorRatePct: nd(),
    streamingOk: null,
    gpuStatusState,
    gpuStatusAt,
  };
}

  /** Inferencia mínima real solo bajo comando /prueba (admin). */
  async minimalInference(apiKey: string, maxTokens: number): Promise<{ ok: boolean; at: string; detail: string }> {
    const origin = this.s.GATEWAY_ORIGIN.replace(/\/$/, "");
    if (useFixtureMode(this.s)) {
      return { ok: true, at: new Date().toISOString(), detail: "mock_probe_ok" };
    }
    const body = {
      model: this.s.GATEWAY_MINI_MODEL_ID,
      messages: [{ role: "user", content: "Responde exactamente: OK" }],
      max_tokens: maxTokens,
      stream: false,
    };
    const res = await fetch(`${origin}/v1/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(120_000),
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    const at = new Date().toISOString();
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, at, detail: `HTTP ${res.status} ${text.slice(0, 200)}` };
    }
    return { ok: true, at, detail: "inference_ok" };
  }
}