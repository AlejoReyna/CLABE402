/* Agent activity timeline: what the gateway's harness is doing while a reply is produced
 * ("Pensando…", "Buscando «…»", "Leyendo dominio.com"), like Claude / ChatGPT / Grok show it.
 * Every step comes from a real gateway event (tool_start / tool_end) or from the model's own
 * reasoning_content; nothing here invents work. Built with DOM nodes and textContent only. */
import type { Clabe402Event } from "./api";
import { icons } from "./icons";
import type { IconName } from "./icons";

import { MAX_REASONING_CHARS } from "./activity-data.js";
import type { Activity, ActivityStep } from "./activity-data.js";
export { parseActivity } from "./activity-data.js";
export type { Activity, ActivityStep } from "./activity-data.js";

const kindOf = (name: string): ActivityStep["kind"] =>
  name === "web_search" ? "search" : name === "web_fetch" ? "fetch"
    : name === "current_time" ? "time" : name === "calculate" ? "calc" : "tool";

const iconOf: Record<ActivityStep["kind"], IconName> = {
  think: "brain", search: "search", fetch: "globe", time: "clock", calc: "calculator", tool: "wrench",
};

export function seconds(ms: number) {
  if (ms < 100) return "<0.1 s";
  const s = ms / 1000;
  return s < 10 ? (Math.round(s * 10) / 10).toLocaleString("es-MX") + " s" : Math.round(s) + " s";
}

function label(step: ActivityStep): string {
  const live = step.state === "active";
  switch (step.kind) {
    case "think":
      if (live) return step.afterTools ? "Analizando resultados" : "Pensando";
      return step.afterTools ? "Analizó los resultados" : "Pensó";
    case "search": return live ? "Buscando en la web" : step.state === "failed" ? "No se pudo buscar" : "Buscó en la web";
    case "fetch": return live ? "Leyendo página" : step.state === "failed" ? "No se pudo abrir" : "Leyó página";
    case "time": return live ? "Consultando la hora" : "Consultó la hora";
    case "calc": return live ? "Calculando" : step.state === "failed" ? "No se pudo calcular" : "Calculó";
    default: return (live ? "Usando " : "Usó ") + (step.name ?? "una herramienta");
  }
}

function outcome(step: ActivityStep): string {
  if (step.state === "stopped") return "detenido";
  if (step.state === "active" || step.ms === undefined) return "";
  const parts: string[] = [];
  if (step.kind === "search" && step.state === "done" && step.results !== undefined) {
    parts.push(step.results === 1 ? "1 resultado" : step.results + " resultados");
  }
  if ((step.kind === "search" || step.kind === "fetch") && step.live === false && step.state === "done") parts.push("caché");
  parts.push(seconds(step.ms));
  return parts.join(" · ");
}

/** One-line summary for the collapsed header: "Pensó 6 s · 2 búsquedas · 1 página". */
export function summary(activity: Activity): string {
  const count = (kind: ActivityStep["kind"]) => activity.steps.filter((s) => s.kind === kind).length;
  const parts = ["Pensó " + seconds(activity.ms)];
  const searches = count("search");
  const pages = count("fetch");
  const others = count("time") + count("calc") + count("tool");
  if (searches) parts.push(searches === 1 ? "1 búsqueda" : searches + " búsquedas");
  if (pages) parts.push(pages === 1 ? "1 página" : pages + " páginas");
  if (others) parts.push(others === 1 ? "1 herramienta" : others + " herramientas");
  return parts.join(" · ");
}

function stepNode(step: ActivityStep): HTMLLIElement {
  const li = document.createElement("li");
  li.className = "activity-step";
  li.dataset.state = step.state;
  li.dataset.kind = step.kind;
  const mark = document.createElement("span");
  mark.className = "activity-mark";
  mark.setAttribute("aria-hidden", "true");
  mark.innerHTML = step.state === "failed" ? icons.circleX : icons[iconOf[step.kind]];
  const body = document.createElement("div");
  body.className = "activity-body";
  const line = document.createElement("p");
  line.className = "activity-line";
  const name = document.createElement("span");
  name.className = "activity-label";
  name.textContent = label(step) + (step.state === "active" ? "…" : "");
  line.append(name);
  if (step.detail) {
    const detail = document.createElement("span");
    detail.className = "activity-detail";
    detail.textContent = step.kind === "search" ? "«" + step.detail + "»" : step.detail;
    detail.title = step.detail;
    line.append(detail);
  }
  const meta = outcome(step);
  if (meta) {
    const metaEl = document.createElement("span");
    metaEl.className = "activity-meta font-digits";
    metaEl.textContent = meta;
    line.append(metaEl);
  }
  body.append(line);
  if (step.text) {
    const thought = document.createElement("p");
    thought.className = "activity-thought";
    thought.textContent = step.text;
    body.append(thought);
  }
  li.append(mark, body);
  return li;
}

function shell(): { root: HTMLDetailsElement; head: HTMLElement; title: HTMLElement; time: HTMLElement; list: HTMLOListElement } {
  const root = document.createElement("details");
  root.className = "activity";
  const head = document.createElement("summary");
  head.className = "activity-head";
  const loader = document.createElement("span");
  loader.className = "dot-matrix-loader";
  loader.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 9; i++) loader.append(document.createElement("i"));
  const doneDot = document.createElement("span");
  doneDot.className = "activity-done-dot";
  doneDot.setAttribute("aria-hidden", "true");
  const title = document.createElement("span");
  title.className = "activity-title";
  const time = document.createElement("span");
  time.className = "activity-time font-digits";
  const chevron = document.createElement("span");
  chevron.className = "activity-chevron";
  chevron.setAttribute("aria-hidden", "true");
  chevron.innerHTML = icons.chevronDown;
  head.append(loader, doneDot, title, time, chevron);
  const list = document.createElement("ol");
  list.className = "activity-steps";
  root.append(head, list);
  return { root, head, title, time, list };
}

/** The finished timeline on a saved reply: collapsed to its summary, expandable. */
export function renderActivity(activity: Activity): HTMLElement {
  const { root, title, list } = shell();
  root.dataset.state = "done";
  title.textContent = summary(activity);
  list.append(...activity.steps.map(stepNode));
  return root;
}

/** The live timeline of a reply being produced. */
export class LiveActivity {
  readonly el: HTMLDetailsElement;
  private readonly title: HTMLElement;
  private readonly time: HTMLElement;
  private readonly list: HTMLOListElement;
  private readonly steps: ActivityStep[] = [];
  /** Where each think step's slice of the cumulative reasoning text begins. */
  private readonly thoughtFrom = new WeakMap<ActivityStep, number>();
  private reasoningLength = 0;
  /** Rendered node per step, rebuilt only when the step changes (so entry motion plays once). */
  private readonly nodes = new WeakMap<ActivityStep, { key: string; node: HTMLLIElement }>();
  private stepStartedAt = performance.now();
  private ticker: ReturnType<typeof setInterval> | undefined;
  /** "live": working; "writing": answer text is streaming; "ended": the stream closed. */
  private phase: "live" | "writing" | "ended" = "live";

  constructor() {
    const parts = shell();
    this.el = parts.root;
    this.title = parts.title;
    this.time = parts.time;
    this.list = parts.list;
    this.el.open = true;
    this.push({ kind: "think", state: "active" });
    this.ticker = setInterval(() => this.tick(), 250);
  }

  private get current(): ActivityStep | undefined {
    const last = this.steps[this.steps.length - 1];
    return last?.state === "active" ? last : undefined;
  }

  private get meaningful() {
    return this.steps.some((s) => s.kind !== "think" || s.text);
  }

  private push(step: ActivityStep) {
    this.steps.push(step);
    this.thoughtFrom.set(step, this.reasoningLength);
    this.stepStartedAt = performance.now();
    this.render();
  }

  private closeCurrent(state: ActivityStep["state"] = "done") {
    const step = this.current;
    if (!step) return;
    step.state = state;
    step.ms = Math.round(performance.now() - this.stepStartedAt);
  }

  toolStart(event: Extract<Clabe402Event, { type: "tool_start" }>) {
    if (this.phase === "ended") return;
    this.closeCurrent();
    this.phase = "live";
    const kind = kindOf(event.name);
    const detail = kind === "search" ? event.query
      : kind === "fetch" ? event.domain || event.url
        : kind === "calc" ? event.expression : undefined;
    this.push({ kind, state: "active", id: event.id, name: event.name, detail: detail || undefined });
  }

  toolEnd(event: Extract<Clabe402Event, { type: "tool_end" }>) {
    if (this.phase === "ended") return;
    const step = [...this.steps].reverse().find((s) => s.state === "active"
      && (event.id !== undefined && s.id !== undefined ? s.id === event.id : s.name === event.name));
    if (!step) return;
    step.state = event.ok ? "done" : "failed";
    step.ms = event.ms;
    step.results = event.results;
    step.live = event.live;
    // Back to the model, which now reads what the tool returned.
    this.push({ kind: "think", state: "active", afterTools: true });
  }

  /** The model's own reasoning text so far (cumulative reasoning_content). */
  reasoning(text: string) {
    if (this.phase === "ended" || !text) return;
    if (this.current?.kind !== "think") {
      this.closeCurrent();
      this.phase = "live";
      this.push({ kind: "think", state: "active" });
    }
    const step = this.current!;
    step.text = text.slice(this.thoughtFrom.get(step) ?? 0).slice(-MAX_REASONING_CHARS);
    this.reasoningLength = text.length;
    this.render();
  }

  /** Answer text started (or resumed after a preamble): close the step and collapse. Tools
   *  that run after a preamble reopen the timeline through toolStart. */
  writing() {
    if (this.phase !== "live") return;
    this.closeCurrent();
    this.phase = "writing";
    this.el.open = false;
    this.render();
  }

  /** The stream closed. Returns what to keep on the message, or undefined when nothing but
   *  the wait happened (no tools, no reasoning): then the element is removed. */
  finish(state: "done" | "stopped" = "done"): Activity | undefined {
    if (this.phase !== "ended") {
      this.closeCurrent(state);
      this.phase = "ended";
      if (this.ticker) clearInterval(this.ticker);
    }
    const snap = this.snapshot();
    if (!snap) {
      this.el.remove();
      return undefined;
    }
    this.el.open = false;
    this.render();
    return snap;
  }

  private snapshot(): Activity | undefined {
    if (!this.meaningful) return undefined;
    // "Pensó N s" counts working time only (the steps), not the time spent writing the answer.
    const ms = this.steps.reduce((n, s) => n + (s.ms ?? (s.state === "active" ? performance.now() - this.stepStartedAt : 0)), 0);
    // Empty think steps under a second only bridge two tools: noise in the saved history.
    const steps = this.steps.filter((s) => s.kind !== "think" || s.text || (s.ms ?? 0) >= 1000);
    return { steps: steps.map(({ id: _id, ...s }) => ({ ...s })), ms: Math.round(ms) };
  }

  private tick() {
    if (this.phase !== "live") return;
    const snap = this.steps.reduce((n, s) => n + (s.ms ?? 0), 0) + (performance.now() - this.stepStartedAt);
    this.time.textContent = seconds(snap);
  }

  private render() {
    this.el.dataset.state = this.phase === "live" ? "live" : this.current?.state === "stopped" ? "stopped" : "done";
    this.el.setAttribute("aria-busy", String(this.phase === "live"));
    // A plain reply (no tools, no reasoning) shows the live "Pensando…" only until text arrives.
    this.el.hidden = this.phase !== "live" && !this.meaningful;
    const step = this.current;
    if (this.phase === "live" && step) {
      this.title.textContent = label(step) + (step.detail ? " " + (step.kind === "search" ? "«" + step.detail + "»" : step.detail) : "") + "…";
      this.tick();
    } else {
      const snap = this.snapshot();
      this.title.textContent = snap ? summary(snap) : "";
      this.time.textContent = "";
    }
    // The lone first "Pensando" is already the header: list only real steps.
    const visible = this.steps.length === 1 && this.steps[0]!.kind === "think" && !this.steps[0]!.text ? [] : this.steps;
    this.list.replaceChildren(...visible.map((step) => {
      const key = [step.state, step.detail, step.ms, step.results, step.live, step.text?.length].join("|");
      const cached = this.nodes.get(step);
      if (cached && cached.key === key) return cached.node;
      const node = stepNode(step);
      if (cached) node.style.animation = "none"; // an update, not a new step
      this.nodes.set(step, { key, node });
      return node;
    }));
    this.list.hidden = visible.length === 0;
  }
}

/** Separates inline thinking (<think>…</think>, as some models send it inside content) from the answer. */
export function splitThinking(raw: string): { thinking: string; answer: string } {
  let thinking = "";
  const answer = raw.replace(/<think>([\s\S]*?)(<\/think>|$)/g, (_all, inner: string) => {
    thinking += inner;
    return "";
  });
  return { thinking: thinking.trim(), answer };
}
