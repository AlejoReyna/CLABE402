import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { ActiveSeats } from "../src/domain/capacity.js";
import type { SeatRefusal } from "../src/domain/capacity.js";
import { config } from "../src/config.js";
import { newVoucherCode } from "../src/domain/voucher.js";
import { fixture } from "./fixture.js";

const integration = { skip: !process.env.TEST_DATABASE_URL, timeout: 30_000 };
const minute = 60_000;

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}
const refused = (value: unknown): value is SeatRefusal => typeof value === "object" && value !== null && "full" in value;

test("ActiveSeats: public seats fill up, judges and the owner keep their own", () => {
  const c = clock();
  const seats = new ActiveSeats({ total: 4, judgeSeats: 1, ownerSeats: 1, idleMs: 5 * minute }, c.now);
  assert.deepEqual(seats.capacity, { public: 2, judge: 1, owner: 1 });
  const a = seats.enter("a", "public");
  const b = seats.enter("b", "public");
  assert.equal(typeof a, "function");
  assert.equal(typeof b, "function");
  const third = seats.enter("c", "public");
  assert.ok(refused(third), "the third person waits");
  assert.equal(third.active, 2);
  assert.equal(third.capacity, 2);
  assert.equal(typeof seats.enter("judge-1", "judge"), "function", "a judge takes the judges' seat");
  assert.equal(typeof seats.enter("owner", "owner"), "function", "the owner takes theirs");
  assert.ok(refused(seats.enter("judge-2", "judge")), "a second judge finds the judges' seat and the public ones taken");
  assert.deepEqual(seats.snapshot().used, { public: 2, judge: 1, owner: 1 });
});

test("ActiveSeats: a judge or the owner falls back to a public seat when theirs is taken", () => {
  const seats = new ActiveSeats({ total: 3, judgeSeats: 1, ownerSeats: 1, idleMs: minute }, clock().now);
  assert.equal(typeof seats.enter("judge-1", "judge"), "function");
  assert.equal(typeof seats.enter("judge-2", "judge"), "function");
  assert.deepEqual(seats.snapshot().used, { public: 1, judge: 1, owner: 0 });
  assert.ok(refused(seats.enter("someone", "public")));
  assert.equal(typeof seats.enter("owner", "owner"), "function", "the owner's seat stayed free");
});

test("ActiveSeats: someone active keeps their seat between messages and loses it after the idle time", () => {
  const c = clock();
  const seats = new ActiveSeats({ total: 2, judgeSeats: 0, ownerSeats: 1, idleMs: 5 * minute }, c.now);
  const first = seats.enter("a", "public");
  assert.equal(typeof first, "function");
  (first as () => void)();
  c.advance(4 * minute);
  const waiting = seats.enter("b", "public");
  assert.ok(refused(waiting), "a's seat is still theirs while they read and type");
  assert.equal(waiting.retryAfterSeconds, 60, "it frees in about a minute");
  const again = seats.enter("a", "public");
  assert.equal(typeof again, "function", "a comes back without asking for a seat again");
  (again as () => void)();
  c.advance(5 * minute);
  assert.equal(typeof seats.enter("b", "public"), "function", "five quiet minutes later the seat is b's");
  assert.equal(seats.snapshot().active, 1);
});

test("ActiveSeats: a request still running holds the seat past the idle time", () => {
  const c = clock();
  const seats = new ActiveSeats({ total: 2, judgeSeats: 0, ownerSeats: 1, idleMs: minute }, c.now);
  const running = seats.enter("agent", "public");
  assert.equal(typeof running, "function");
  c.advance(10 * minute);
  const waiting = seats.enter("b", "public");
  assert.ok(refused(waiting));
  assert.equal(waiting.retryAfterSeconds, 60, "no idle seat: the estimate is the idle time");
});

test("ActiveSeats: a refused request gives back the seat it had just taken, not one it already had", () => {
  const c = clock();
  const seats = new ActiveSeats({ total: 2, judgeSeats: 0, ownerSeats: 1, idleMs: minute }, c.now);
  const failed = seats.enter("broke", "public") as (keep?: boolean) => void;
  failed(false);
  assert.equal(seats.snapshot().active, 0);
  const ok = seats.enter("a", "public") as (keep?: boolean) => void;
  ok(true);
  const later = seats.enter("a", "public") as (keep?: boolean) => void;
  later(false);
  assert.equal(seats.snapshot().active, 1, "an error later in a conversation does not throw a person out");
  later(false);
  assert.equal(seats.snapshot().used.public, 1, "release is idempotent");
});

test("ActiveSeats: the total must leave at least one public seat", () => {
  assert.throws(() => new ActiveSeats({ total: 2, judgeSeats: 1, ownerSeats: 1, idleMs: minute }));
});

test("config: the cap is 5 by default (3 public, 1 judge, 1 owner) and checks its seats", () => {
  const base = {
    DATABASE_URL: "postgres://db.example/x", PEY_API_KEY: "k", PEY_WEBHOOK_SECRET: "whsec_BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcH", UPSTREAM_LLM_API_KEY: "k",
    UPSTREAM_LLM_BASE_URL: "https://gpu.example/v1", PUBLIC_ORIGIN: "https://clabe402.example",
  };
  const byDefault = config(base as NodeJS.ProcessEnv);
  assert.equal(byDefault.GPU_ACTIVE_USERS_MAX, 5);
  assert.equal(config({ ...base, GPU_ACTIVE_USERS_MAX: "0" } as NodeJS.ProcessEnv).GPU_ACTIVE_USERS_MAX, 0, "0 turns it off");
  const on = config({ ...base, GPU_OWNER_ACCOUNT_IDS: "6f1c1a8e-3a0b-4c7e-9d2f-1b2c3d4e5f60",
    GPU_ACTIVE_USERS_MODELS: "gemma-4-26b" } as NodeJS.ProcessEnv);
  assert.equal(on.GPU_ACTIVE_USERS_JUDGE_SEATS, 1);
  assert.equal(on.GPU_ACTIVE_USERS_OWNER_SEATS, 1);
  assert.equal(on.GPU_ACTIVE_USERS_IDLE_SECONDS, 300);
  assert.deepEqual(on.GPU_ACTIVE_USERS_MODELS, ["gemma-4-26b"]);
  assert.throws(() => config({ ...base, GPU_ACTIVE_USERS_MAX: "2" } as NodeJS.ProcessEnv), /GPU_ACTIVE_USERS_MAX/);
  assert.throws(() => config({ ...base, GPU_OWNER_ACCOUNT_IDS: "alexis" } as NodeJS.ProcessEnv), /GPU_OWNER_ACCOUNT_IDS/);
});

async function judgeKey(f: Awaited<ReturnType<typeof fixture>>) {
  const code = newVoucherCode();
  await f.store.createVouchers({ codes: [code.normalized], campaign: "jurado", amount: 20_000_000n, maxRedemptions: 1,
    expiresAt: new Date(Date.now() + 86_400_000) });
  const response = await fetch(f.url + "/v1/vouchers/redeem", {
    method: "POST", body: JSON.stringify({ code: code.display }),
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "192.0.2." + Math.floor(Math.random() * 250 + 1) },
  });
  assert.equal(response.status, 201);
  return { Authorization: "Bearer " + ((await response.json()) as { api_key: string }).api_key };
}

const ask = (f: { url: string }, headers: Record<string, string>, path = "/v1/chat/completions") =>
  fetch(f.url + path, {
    method: "POST", headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(path === "/v1/messages"
      ? { model: "qwen3.6-35b-a3b", max_tokens: 64, messages: [{ role: "user", content: "Hola" }] }
      : { model: "qwen3.6-35b-a3b", messages: [{ role: "user", content: "Hola" }] }),
  });

test("gateway: with every seat taken a newcomer gets 429 gpu_full, uncharged, and judges and the owner still get in",
  integration, async (t) => {
    // The owner's account exists before the gateway that knows it starts.
    const first = await fixture();
    const owner = await first.session();
    await first.seed(owner.id, 10_000_000n);
    first.close();

    const f = await fixture(false, undefined, undefined, {
      priorityCampaigns: ["jurado"],
      activeSeats: { policy: { total: 3, judgeSeats: 1, ownerSeats: 1, idleMs: 1_500 }, ownerAccounts: [owner.id], models: [] },
    });
    t.after(f.close);
    const broke = await f.session();
    const a = await f.session();
    await f.seed(a.id, 10_000_000n);
    const b = await f.session();
    await f.seed(b.id, 10_000_000n);

    // Turned away further on (no balance): that person does not keep the only public seat.
    const noBalance = await ask(f, broke.headers);
    assert.equal(noBalance.status, 402);
    await noBalance.text();

    const answered = await ask(f, a.headers);
    assert.equal(answered.status, 200);
    await answered.text();

    const before = await b.snapshot();
    const full = await ask(f, b.headers);
    assert.equal(full.status, 429);
    assert.ok(Number(full.headers.get("retry-after")) >= 1);
    const error = ((await full.json()) as { error: { code: string; message: string; retry_after_seconds: number } }).error;
    assert.equal(error.code, "gpu_full");
    assert.match(error.message, /Clabe402 está lleno/);
    assert.match(error.message, /no se cobró/);
    assert.equal((await b.snapshot()).balance_mxn, before.balance_mxn);

    // Claude Code (Anthropic Messages) gets the same refusal with retry-after.
    const messages = await ask(f, b.headers, "/v1/messages");
    assert.equal(messages.status, 429);
    assert.ok(messages.headers.get("retry-after"));
    assert.equal(((await messages.json()) as { error: { code: string } }).error.code, "gpu_full");

    const judge = await judgeKey(f);
    const judged = await ask(f, judge);
    assert.equal(judged.status, 200, "the judges' seat");
    await judged.text();
    const own = await ask(f, owner.headers);
    assert.equal(own.status, 200, "the owner's seat");
    await own.text();
    const secondJudge = await judgeKey(f);
    const turnedAway = await ask(f, secondJudge);
    assert.equal(turnedAway.status, 429, "a second judge finds every seat it may take held");
    await turnedAway.text();

    const status = (await (await fetch(f.url + "/v1/gpu/status")).json()) as { seats?: { active: number; total: number; public_free: number } };
    assert.deepEqual(status.seats, { active: 3, total: 3, public_free: 0 });

    // After a quiet spell as long as the idle time, the public seat is b's.
    await delay(1_600);
    const later = await ask(f, b.headers);
    assert.equal(later.status, 200);
    await later.text();
  });

test("gateway: the cap only covers the models it names", integration, async (t) => {
  const f = await fixture(false, undefined, undefined, {
    activeSeats: { policy: { total: 2, judgeSeats: 0, ownerSeats: 1, idleMs: 60_000 }, ownerAccounts: [], models: ["gemma-4-26b"] },
  });
  t.after(f.close);
  const a = await f.session();
  await f.seed(a.id, 10_000_000n);
  const b = await f.session();
  await f.seed(b.id, 10_000_000n);
  for (const who of [a, b]) {
    const response = await ask(f, who.headers);
    assert.equal(response.status, 200);
    await response.text();
  }
});
