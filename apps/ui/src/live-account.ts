import type { Account, DomainEvent, UsageStats } from "@refillmx/shared";
import { icon } from "./icons";

/**
 * "Cuenta en vivo" for the Companion view: current request spend, how many requests the balance still covers,
 * and a thermal-style receipt of the last finished request. Pure DOM updates (no inline styles, CSP style-src 'self').
 */
type Working = Extract<DomainEvent, { type: "WORKING" }>;
type Done = Extract<DomainEvent, { type: "THREAD_DONE" }>;
type Live = { model?: string; reserved?: number; started: number };
type Receipt = { model?: string; prompt?: number; completion?: number; cost: number; at: Date };

const WINDOW = 20;
const live = new Map<string, Live>();
let avgCost = 0;
let samples = 0;
let balance = 0;
let threshold = 0;
let lastReceipt: Receipt | null = null;
let ticker: number | undefined;

const money = new Intl.NumberFormat("es-MX", {
  style: "currency", currency: "MXN", minimumFractionDigits: 2, maximumFractionDigits: 4,
});
const short = new Intl.NumberFormat("es-MX", {
  style: "currency", currency: "MXN", minimumFractionDigits: 2, maximumFractionDigits: 2,
});
const brief = (value: number) => (value > 0 && value < 0.01 ? money : short).format(value);
const count = new Intl.NumberFormat("es-MX");
const clock = new Intl.DateTimeFormat("es-MX", { hour: "2-digit", minute: "2-digit" });
const say = (id: string, text: string) => {
  const target = document.getElementById(id);
  if (target) target.textContent = text;
};

/** The receipt is kept in code for later; flip to true to render it in the Companion view again. */
export const SHOW_RECEIPT = false;

export function renderLiveAccount() {
  return `<div class="live-account" id="live-account" data-working="false">
    <div class="live-tiles">
      <div class="live-tile" id="live-request">
        <span class="live-tile-label">${icon.timer}<span id="live-request-label">Última petición</span></span>
        <strong id="live-request-value">—</strong>
        <span class="live-tile-sub" id="live-request-sub">Sin peticiones todavía</span>
      </div>
      <div class="live-tile" id="live-autonomy" data-level="ok">
        <span class="live-tile-label">${icon.gauge}<span>Te alcanza para</span></span>
        <strong id="live-autonomy-value">—</strong>
        <span class="live-tile-sub" id="live-autonomy-sub">Se calcula con tu uso</span>
      </div>
    </div>
    ${SHOW_RECEIPT ? renderReceipt() : ""}
  </div>`;
}

function renderReceipt() {
  return `<div class="ticket" id="ticket" role="group" aria-labelledby="ticket-title" data-empty="true">
      <div class="ticket-head"><span id="ticket-title">${icon.receipt}<span>Último recibo</span></span><span id="ticket-time">--:--</span></div>
      <dl class="ticket-lines">
        <div><dt>Modelo</dt><dd id="ticket-model">—</dd></div>
        <div><dt>Tokens</dt><dd id="ticket-tokens">—</dd></div>
        <div class="ticket-total"><dt>Total</dt><dd id="ticket-cost">—</dd></div>
      </dl>
    </div>`;
}

/** Requests left at the recent average cost; null until there is history. */
export function autonomy(current = balance) {
  if (!samples || avgCost <= 0) return null;
  return Math.max(0, Math.floor(current / avgCost));
}

export function autonomyText(current = balance) {
  const left = autonomy(current);
  if (left === null) return null;
  if (left === 0) return "menos de 1 pregunta";
  return "~" + (left > 999 ? "999+" : count.format(left)) + (left === 1 ? " pregunta" : " preguntas");
}

function paintAutonomy() {
  const left = autonomy();
  const tile = document.getElementById("live-autonomy");
  if (left === null) {
    say("live-autonomy-value", "—");
    say("live-autonomy-sub", "Tras tu 1.ª pregunta");
    if (tile) tile.dataset.level = "ok";
    return;
  }
  say("live-autonomy-value", left > 999 ? "999+" : count.format(left));
  say("live-autonomy-sub", (left === 1 ? "pregunta" : "preguntas") + " · prom. " + brief(avgCost));
  if (tile) tile.dataset.level = left <= 3 || balance < threshold ? "low" : "ok";
}

function paintReceipt() {
  if (!lastReceipt) return;
  const { model, prompt, completion, cost, at } = lastReceipt;
  if (!live.size) {
    say("live-request-label", "Última petición");
    say("live-request-value", money.format(cost));
    say("live-request-sub", model ?? "Cobrada a tu saldo");
  }
  const ticket = document.getElementById("ticket");
  if (!ticket) return;
  ticket.dataset.empty = "false";
  say("ticket-time", clock.format(at));
  say("ticket-model", model ?? "—");
  say("ticket-tokens", prompt !== undefined && completion !== undefined
    ? count.format(prompt) + " ent · " + count.format(completion) + " sal" : "—");
  say("ticket-cost", money.format(cost) + " MXN");
}

function elapsed(since: number) {
  const seconds = Math.max(0, Math.floor((Date.now() - since) / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

export function reservedBalance() {
  return [...live.values()].reduce((sum, entry) => sum + (entry.reserved ?? 0), 0);
}

function paintWorking() {
  const box = document.getElementById("live-account");
  if (box) box.dataset.working = String(live.size > 0);
  const hold = document.getElementById("balance-hold");
  const held = reservedBalance();
  if (hold) {
    hold.hidden = held <= 0;
    hold.textContent = "−" + brief(held) + " en uso";
  }
  if (!live.size) {
    if (ticker !== undefined) window.clearInterval(ticker);
    ticker = undefined;
    if (lastReceipt) paintReceipt();
    else {
      say("live-request-label", "Última petición");
      say("live-request-value", "—");
      say("live-request-sub", "Sin peticiones todavía");
    }
    return;
  }
  const entries = [...live.values()];
  const reserved = entries.reduce((sum, entry) => sum + (entry.reserved ?? 0), 0);
  const oldest = Math.min(...entries.map((entry) => entry.started));
  say("live-request-label", live.size > 1 ? live.size + " peticiones en curso" : "Petición en curso");
  say("live-request-value", reserved > 0 ? "≤ " + money.format(reserved) : elapsed(oldest));
  say("live-request-sub", (reserved > 0 ? "reserva máx. · " : "trabajando · ") + elapsed(oldest));
  if (ticker === undefined) ticker = window.setInterval(paintWorking, 1000);
}

export function applyLiveAccount(account: Account) {
  balance = Number(account.balance_mxn);
  const stats: UsageStats | undefined = account.usage_stats;
  if (stats) {
    samples = Math.min(stats.samples, WINDOW);
    avgCost = Number(stats.avg_cost_mxn);
    if (stats.last) lastReceipt = {
      model: stats.last.model, prompt: stats.last.prompt_tokens, completion: stats.last.completion_tokens,
      cost: Number(stats.last.cost_mxn), at: new Date(stats.last.created_at),
    };
  } else {
    // Older gateways: estimate from the ledger entries the snapshot already carries.
    const usage = account.recent.filter((entry) => entry.type === "USAGE_LLM");
    samples = usage.length;
    avgCost = samples ? usage.reduce((sum, entry) => sum + Math.abs(Number(entry.amount_mxn)), 0) / samples : 0;
    const last = usage[0];
    if (last) lastReceipt = { cost: Math.abs(Number(last.amount_mxn)), at: new Date(last.created_at) };
  }
  paintReceipt();
  paintWorking();
  threshold = Number(account.low_balance_threshold_mxn);
  paintAutonomy();
}

export function setLiveBalance(value: string) {
  balance = Number(value);
  paintAutonomy();
}

export function liveWorking(event: Working) {
  live.set(event.request_id, {
    model: event.model, reserved: event.reserved_mxn ? Number(event.reserved_mxn) : undefined, started: Date.now(),
  });
  paintWorking();
}

function markFresh() {
  const ticket = document.getElementById("ticket");
  if (!ticket) return;
  ticket.dataset.fresh = "false";
  void ticket.offsetWidth;
  ticket.dataset.fresh = "true";
}

export function liveDone(event: Done) {
  if (!event.request_id) return;
  live.delete(event.request_id);
  if (event.cost_mxn) {
    const cost = Number(event.cost_mxn);
    samples = Math.min(samples + 1, WINDOW);
    avgCost = avgCost + (cost - avgCost) / samples;
    lastReceipt = {
      model: event.model, prompt: event.prompt_tokens, completion: event.completion_tokens, cost, at: new Date(),
    };
  }
  balance = Number(event.balance_mxn);
  paintWorking();
  paintReceipt();
  paintAutonomy();
  if (event.cost_mxn) markFresh();
}

export function liveFailed(requestId: string) {
  live.delete(requestId);
  paintWorking();
}

export function liveCount() {
  return live.size;
}
