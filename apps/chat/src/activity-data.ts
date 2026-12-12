/* Shape of a saved agent activity timeline, and its validation. No DOM: also loaded by API tests via threads.ts. */
export type ActivityStep = {
  kind: "think" | "search" | "fetch" | "time" | "calc" | "tool";
  /** Tool argument shown next to the label: the query, domain or expression. */
  detail?: string;
  state: "active" | "done" | "failed" | "stopped";
  ms?: number;
  /** search/fetch: sources the execution returned. */
  results?: number;
  /** False when the gateway answered from its search cache. */
  live?: boolean;
  /** think: the model's own reasoning text, when it sent any. */
  text?: string;
  /** Pairs tool_start with tool_end (gateway sequence). */
  id?: number;
  name?: string;
  /** think steps after a tool ran read "Analizando resultados". */
  afterTools?: boolean;
};
export type Activity = { steps: ActivityStep[]; ms: number };


export const MAX_REASONING_CHARS = 8_000;

/** Validates a persisted activity (localStorage is user-editable). */
export function parseActivity(raw: unknown): Activity | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = raw as { steps?: unknown; ms?: unknown };
  if (!Array.isArray(value.steps) || typeof value.ms !== "number" || !Number.isFinite(value.ms)) return undefined;
  const kinds = new Set(["think", "search", "fetch", "time", "calc", "tool"]);
  const states = new Set(["done", "failed", "stopped"]);
  const steps: ActivityStep[] = [];
  for (const s of value.steps.slice(0, 40)) {
    if (!s || typeof s !== "object") continue;
    const step = s as Record<string, unknown>;
    if (typeof step.kind !== "string" || !kinds.has(step.kind)) continue;
    steps.push({
      kind: step.kind as ActivityStep["kind"],
      state: typeof step.state === "string" && states.has(step.state) ? step.state as ActivityStep["state"] : "done",
      detail: typeof step.detail === "string" ? step.detail.slice(0, 300) : undefined,
      ms: typeof step.ms === "number" && Number.isFinite(step.ms) ? step.ms : undefined,
      results: typeof step.results === "number" ? step.results : undefined,
      live: typeof step.live === "boolean" ? step.live : undefined,
      text: typeof step.text === "string" ? step.text.slice(-MAX_REASONING_CHARS) : undefined,
      name: typeof step.name === "string" ? step.name.slice(0, 60) : undefined,
      afterTools: step.afterTools === true || undefined,
    });
  }
  return steps.length ? { steps, ms: value.ms } : undefined;
}

