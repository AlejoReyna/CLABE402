import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg, { type Pool } from "pg";
import { WakingProvider } from "../src/adapters/gpu-waker.js";
import { PostgresInferenceMetrics } from "../src/adapters/inference-metrics.js";
import { replayAsStream } from "../src/adapters/upstream.js";
import { ChatGateway } from "../src/application/chat.js";
import type { InferenceAttempt, InferenceMetrics, InferenceRequest } from "../src/application/inference-observability.js";
import { catalog } from "../src/domain/catalog.js";
import type { ChatRequest, LlmProvider, UsageLedger } from "../src/ports/services.js";
import { fixture } from "./fixture.js";

const [primary, secondary] = catalog(19_770_000n, 1_200_000n, {
  extraModels: [{ id: "mini", upstream: "mini-upstream", runtime: { provider: "test", gpu: "L4", region: "test-region" } }],
}) as [ReturnType<typeof catalog>[number], ReturnType<typeof catalog>[number]];
const model = primary.public.id;
const usage = { prompt_tokens: 220, completion_tokens: 100, total_tokens: 320, prompt_tokens_details: { cached_tokens: 60 } };
const frame = (value: unknown) => "data: " + JSON.stringify(value) + "\r\n\r\n";
const done = "data: [DONE]\r\n\r\n";
const headers = { "Content-Type": "text/event-stream" };
const delta = (value: object, finish_reason?: string) => frame({ choices: [{ delta: value, finish_reason }] });
const privateMarker = "DO_NOT_RECORD_CONTENT";
const reply = (message: object = { content: privateMarker }) => ({
  usage, choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: "stop" }],
});
const request = (stream: boolean, tools?: ChatRequest["tools"]): ChatRequest => ({
  model, stream, messages: [{ role: "user", content: privateMarker }], tools,
});
const tool = { type: "function" as const, function: { name: "calculate" } };
const toolCall = { id: "private_tool_id", type: "function", function: { name: "calculate", arguments: '{"expression":"2+2"}' } };

class Recorder implements InferenceMetrics {
  attempts: InferenceAttempt[] = [];
  requests: InferenceRequest[] = [];
  record(sample: InferenceAttempt) { this.attempts.push(sample); }
  recordRequest(sample: InferenceRequest) { this.requests.push(sample); }
}

function gateway(complete: LlmProvider["complete"], metrics?: InferenceMetrics) {
  const audit: unknown[] = [];
  let balance = 10_000_000n;
  let reserved: string | undefined;
  const ledger: UsageLedger = {
    async reserve(id, _account, estimate) {
      assert.equal(reserved, undefined);
      reserved = id;
      audit.push(["reserve", estimate]);
      return null;
    },
    async settle(id, _account, usedModel, counts, cost) {
      assert.equal(id, reserved, "one settlement for the original reservation");
      reserved = undefined;
      balance -= cost;
      audit.push(["settle", usedModel, counts.prompt_tokens, counts.completion_tokens, cost]);
    },
    async emit() {},
    async release(id) {
      assert.equal(id, reserved, "one release for the original reservation");
      reserved = undefined;
      audit.push(["release"]);
    },
  };
  return {
    service: new ChatGateway(ledger, { complete }, async () => null, 19_770_000n, 1_200_000n,
      undefined, { gpu: "unverified runtime default" }, undefined, {
        inferenceMetrics: metrics, inferencePrimaryGpu: null, sleep: async () => undefined,
      }),
    financial: () => ({ audit, balance, reserved: Boolean(reserved) }),
  };
}

for (const [protocol, method] of [["chat", "run"], ["responses", "runResponses"], ["messages", "runMessages"]] as const) {
  const cases = [
    { name: "large valid JSON", stream: false, response: () => Response.json(reply({ content: privateMarker.repeat(20_000) })),
      status: 200, attempt: "ok", request: "ok", inspection: "valid", transport: "eof", debit: "settle" },
    { name: "large invalid JSON", stream: false, response: () => new Response("x".repeat(270_000), { headers: { "Content-Type": "application/json" } }),
      status: 502, attempt: "invalid_response", request: "invalid_response", inspection: "invalid", transport: "eof", debit: "release" },
    { name: "JSON without usage", stream: false, response: () => Response.json({ choices: reply().choices }),
      status: 502, attempt: "invalid_response", request: "invalid_response", inspection: "valid", transport: "eof", debit: "release" },
    { name: "JSON instead of SSE", stream: true, response: () => Response.json(reply()),
      status: 502, attempt: "invalid_response", request: "invalid_response", inspection: "invalid", transport: "headers_only", debit: "release" },
    { name: "empty DONE", stream: true, response: () => new Response(done, { headers }),
      status: 200, attempt: "invalid_response", request: "ok", inspection: "invalid", transport: "terminal_frame", debit: "release" },
    { name: "malformed SSE", stream: true, response: () => new Response("data: {broken\n\n" + done, { headers }),
      status: 200, attempt: "invalid_response", request: "invalid_response", inspection: "invalid", transport: "body_started", debit: "release" },
    { name: "interrupted SSE", stream: true, response: () => new Response(delta({ content: privateMarker }), { headers }),
      status: 200, attempt: "interrupted", request: "interrupted", inspection: "incomplete", transport: "eof", debit: "settle" },
    { name: "in-band provider error", stream: true, response: () => new Response(frame({ error: { message: privateMarker } }), { headers }),
      status: 200, attempt: "provider_error", request: "provider_error", inspection: "not_applicable", transport: "body_started", debit: "release" },
    { name: "native success without usage", stream: true, response: () => new Response(delta({ content: privateMarker }) + done, { headers }),
      status: 200, attempt: "ok", request: "ok", inspection: "valid", transport: "terminal_frame", debit: "settle" },
    { name: "clean EOF with usage", stream: true, response: () => new Response(delta({ content: privateMarker }, "stop") + frame({ usage }), { headers }),
      status: 200, attempt: "ok", request: "ok", inspection: "valid", transport: "eof", debit: "settle" },
    { name: "truncated SSE after finish and usage", stream: true,
      response: () => new Response(delta({ content: privateMarker }, "stop") + frame({ usage }) + "data: {", { headers }),
      status: 200, attempt: "interrupted", request: "ok", inspection: "incomplete", transport: "eof", debit: "settle" },
    { name: "SSE above inspection cap", stream: true, response: () => new Response(delta({ content: privateMarker.repeat(20_000) }) + done, { headers }),
      status: 200, attempt: "uninspected", request: "ok", inspection: "uninspected_limit", transport: "terminal_frame", debit: "settle" },
  ] as const;
  for (const scenario of cases) {
    test(protocol + " / " + scenario.name + " preserves billing", async () => {
      const metrics = new Recorder();
      const observed = gateway(async () => scenario.response(), metrics);
      const baseline = gateway(async () => scenario.response());
      for (const { service } of [observed, baseline]) {
        const response = await service[method]("account", primary, request(scenario.stream));
        assert.equal(response.status, scenario.status);
        await response.text();
      }
      assert.deepEqual(observed.financial(), baseline.financial());
      assert.equal(observed.financial().reserved, false);
      assert.deepEqual(observed.financial().audit.map((entry) => (entry as unknown[])[0]), ["reserve", scenario.debit]);
      assert.equal(metrics.attempts.length, 1);
      assert.equal(metrics.requests.length, 1);
      const [attempt] = metrics.attempts;
      const [summary] = metrics.requests;
      assert.deepEqual([attempt!.outcome, attempt!.inspection, attempt!.transport], [scenario.attempt, scenario.inspection, scenario.transport]);
      assert.equal(summary!.outcome, scenario.request);
      assert.equal(summary!.protocol, protocol);
      assert.equal(summary!.request_id, attempt!.request_id);
      assert.equal(attempt!.gpu, null);
      assert.doesNotMatch(JSON.stringify(metrics), new RegExp(privateMarker + "|account"));
      if (scenario.name === "native success without usage") {
        assert.equal(attempt!.prompt_tokens, null);
        assert.equal(summary!.billing_usage_source, "estimated");
      }
    });
  }

  test(protocol + " / replay and harness JSON conversion are kept out of native TTFT", async () => {
    const metrics = new Recorder();
    const replay = gateway(async () => replayAsStream(reply(), primary.upstream), metrics);
    await (await replay.service[method]("account", primary, request(true))).text();
    const harness = gateway(async () => Response.json(reply()), metrics);
    await (await harness.service[method]("account", primary, request(true, [tool]))).text();
    assert.deepEqual(metrics.attempts.map((a) => [a.stream_mode, a.first_output_ms, a.first_text_ms, a.outcome]), [
      ["emulated", null, null, "ok"], ["none", null, null, "ok"],
    ]);
    assert.ok(metrics.requests.every((r) => r.stream_effective && r.stream_requested));
  });

  test(protocol + " / explicit rejection cancels an unread provider body exactly once", async () => {
    let cancels = 0;
    const metrics = new Recorder();
    const { service } = gateway(async () => new Response(new ReadableStream({ cancel() { cancels++; } }), {
      headers: { "Content-Type": "application/json" },
    }), metrics);
    assert.equal((await service[method]("account", primary, request(true))).status, 502);
    assert.equal(cancels, 1);
    assert.equal(metrics.attempts.length, 1);
    assert.equal(metrics.attempts[0]!.gateway_outcome, "rejected");
  });
}

test("classifies headers timeout, network retry, cancellation during body and stream read failure", async () => {
  const metrics = new Recorder();
  const timeout = gateway(async () => { throw new DOMException(privateMarker, "TimeoutError"); }, metrics);
  await timeout.service.run("account", primary, request(false));
  let calls = 0;
  const retry = gateway(async () => {
    if (++calls === 1) throw new TypeError("fetch failed");
    return Response.json(reply());
  }, metrics);
  await retry.service.run("account", primary, request(false));
  const abort = new AbortController();
  const cancel = gateway(async (_request, _model, _tokens, signal) => new Response(new ReadableStream({
    start(controller) {
      signal!.addEventListener("abort", () => controller.error(signal!.reason), { once: true });
    },
  }), { headers }), metrics);
  const cancelled = await cancel.service.run("account", primary, request(true), { signal: abort.signal });
  abort.abort();
  await cancelled.text();
  const interrupted = gateway(async () => new Response(new ReadableStream({
    start(controller) { controller.error(new Error(privateMarker)); },
  }), { headers }), metrics);
  await (await interrupted.service.run("account", primary, request(true))).text();

  assert.deepEqual(metrics.attempts.map((a) => [a.ordinal, a.round, a.attempt, a.outcome, a.transport]), [
    [1, 1, 1, "timeout", "no_headers"], [1, 1, 1, "network_error", "no_headers"],
    [2, 1, 2, "ok", "eof"], [1, 1, 1, "cancelled", "aborted"], [1, 1, 1, "interrupted", "body_error"],
  ]);
  assert.deepEqual(metrics.requests.map((r) => r.outcome), ["timeout", "ok", "cancelled", "interrupted"]);
  assert.equal(metrics.attempts[1]!.request_id, metrics.attempts[2]!.request_id);
  assert.equal(retry.financial().audit.length, 2);
  assert.doesNotMatch(JSON.stringify(metrics), new RegExp(privateMarker));
});

test("GPU probe and fallback share a request without guessing hardware or creating a second debit", async () => {
  const metrics = new Recorder();
  let start = 0;
  const waking = new WakingProvider({
    warmup: async () => false,
    complete: async () => { throw new Error("cold provider should never receive inference"); },
  }, { wake() { start++; return true; } }, undefined, undefined, () => 100_000);
  const { service, financial } = gateway((input, id, max, signal) => id === primary.upstream
    ? waking.complete(input, id, max, signal) : Promise.resolve(Response.json(reply())), metrics);
  assert.equal((await service.run("account", primary, request(false), { coldFallbackModel: secondary })).status, 200);
  const [summary] = metrics.requests;
  assert.equal(start, 1);
  assert.equal(summary!.requested_model_id, model);
  assert.equal(summary!.model_id, secondary.public.id);
  assert.equal(summary!.outcome, "ok");
  assert.deepEqual(metrics.attempts.map((a) => [a.request_id, a.ordinal, a.round, a.attempt, a.outcome, a.fallback_reason, a.gpu, a.gpu_start_dispatched]), [
    [summary!.request_id, 1, 1, 1, "gpu_warming", null, null, true],
    [summary!.request_id, 2, 1, 1, "ok", "gpu_warming", "L4", false],
  ]);
  assert.equal(financial().audit.length, 2);
});

for (const stream of [false, true]) {
  test("tool rounds correlate and aggregate billed usage once (stream=" + stream + ")", async () => {
    let calls = 0;
    const metrics = new Recorder();
    const { service, financial } = gateway(async () => {
      const message = ++calls === 1 ? { tool_calls: [toolCall] } : { content: privateMarker };
      return stream
        ? new Response(delta(message, calls === 1 ? "tool_calls" : "stop") + frame({ usage }) + done, { headers })
        : Response.json(reply(message));
    }, metrics);
    await (await service.run("account", primary, request(stream, [tool]))).text();
    const [summary] = metrics.requests;
    assert.equal(calls, 2);
    assert.equal(summary!.rounds, 2);
    assert.equal(summary!.tools_executed, 1);
    assert.equal(summary!.tool_output, true);
    assert.equal(summary!.billing_usage_source, "aggregate");
    assert.deepEqual(metrics.attempts.map((a) => [a.request_id, a.ordinal, a.round, a.attempt, a.outcome, a.prompt_tokens]), [
      [summary!.request_id, 1, 1, 1, "ok", 220], [summary!.request_id, 2, 2, 1, "ok", 220],
    ]);
    assert.deepEqual((financial().audit[1] as unknown[]).slice(0, 4), ["settle", model, 440, 200]);
    assert.doesNotMatch(JSON.stringify(metrics), /private_tool_id|expr|DO_NOT_RECORD/);
  });
}

test("headers, useful output and visible text are separate native streaming landmarks", async () => {
  const metrics = new Recorder();
  const chunks = [": ping\r\n\r\ndata: ", JSON.stringify({ choices: [{ delta: { reasoning_content: privateMarker } }] }) + "\r\n\r\n",
    delta({ content: privateMarker }, "stop"), frame({ usage }), done];
  const { service } = gateway(async () => new Response(new ReadableStream({
    async pull(controller) {
      await delay(6);
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(new TextEncoder().encode(chunk));
      else controller.close();
    },
  }), { headers }), metrics);
  await (await service.run("account", primary, request(true))).text();
  const [a] = metrics.attempts;
  assert.ok(a!.headers_ms! < a!.first_output_ms!);
  assert.ok(a!.first_output_ms! < a!.first_text_ms!);
  assert.ok(a!.first_text_ms! <= a!.last_output_ms! && a!.last_output_ms! <= a!.duration_ms);
  assert.equal(a!.cached_input_tokens, 60);
});

test("writer bounds saturation and flushes with atomic sample batches and an allowlist", async () => {
  let unblock!: () => void;
  const gate = new Promise<void>((resolve) => { unblock = resolve; });
  const writes: string[][] = [];
  const sink = new PostgresInferenceMetrics({ async query(_sql: string, params: string[]) {
    writes.push(params);
    await gate;
  } } as unknown as Pick<Pool, "query">);
  const metrics = new Recorder();
  await gateway(async () => Response.json(reply()), metrics).service.run("account", primary, request(false));
  const sample = { ...metrics.attempts[0]!, prompt: privateMarker, api_key: privateMarker };
  for (let i = 0; i < 300; i++) sink.record(sample);
  unblock();
  const stats = await sink.close();
  assert.deepEqual(stats, { received: 300, persisted: 256, dropped_saturation: 44, dropped_write: 0,
    dropped_shutdown: 0, unconfirmed_shutdown: 0, persistence_errors: 0, queue_depth: 0, in_flight: 0 });
  assert.equal(writes.length, 4);
  assert.doesNotMatch(JSON.stringify(writes), /DO_NOT_RECORD|api_key/);
});

test("database outages are counted without reaching billing; stuck shutdown is bounded", async () => {
  const down = new PostgresInferenceMetrics({ async query() { throw new Error(privateMarker); } } as unknown as Pick<Pool, "query">);
  const service = gateway(async () => Response.json(reply()), down);
  assert.equal((await service.service.run("account", primary, request(false))).status, 200);
  const healthy = gateway(async () => Response.json(reply()));
  await healthy.service.run("account", primary, request(false));
  assert.deepEqual(service.financial(), healthy.financial());
  const outage = await down.close();
  assert.equal(outage.dropped_write, 2);
  assert.equal(outage.persisted, 0);
  assert.ok(outage.persistence_errors >= 1);

  const recorder = new Recorder();
  await gateway(async () => Response.json(reply()), recorder).service.run("account", primary, request(false));
  let unblock!: () => void;
  const stuck = new PostgresInferenceMetrics({ query: () => new Promise<void>((resolve) => {
    unblock = resolve;
  }) } as unknown as Pick<Pool, "query">);
  stuck.record(recorder.attempts[0]!);
  await Promise.resolve();
  stuck.recordRequest(recorder.requests[0]!);
  await stuck.close(10);
  stuck.recordRequest(recorder.requests[0]!);
  assert.deepEqual(stuck.stats(), { received: 3, persisted: 0, dropped_saturation: 0, dropped_write: 0,
    dropped_shutdown: 2, unconfirmed_shutdown: 1, persistence_errors: 0, queue_depth: 0, in_flight: 0 });
  unblock();
});

test("a refused PostgreSQL connection only drops telemetry", async () => {
  const socketDir = await mkdtemp(join(tmpdir(), "inference-no-postgres-"));
  const pool = new pg.Pool({ host: socketDir, database: "no_server", max: 1, connectionTimeoutMillis: 250 });
  try {
    const sink = new PostgresInferenceMetrics(pool);
    const observed = gateway(async () => Response.json(reply()), sink);
    const baseline = gateway(async () => Response.json(reply()));
    assert.equal((await observed.service.run("account", primary, request(false))).status, 200);
    await baseline.service.run("account", primary, request(false));
    assert.deepEqual(observed.financial(), baseline.financial());
    const stats = await sink.close();
    assert.equal(stats.dropped_write, stats.received);
    assert.equal(stats.persisted, 0);
  } finally {
    await pool.end();
    await rmdir(socketDir);
  }
});

test("a synchronous telemetry sink failure is isolated from rendering and billing", async () => {
  const fail = () => { throw new Error(privateMarker); };
  const observed = gateway(async () => Response.json(reply()), { record: fail, recordRequest: fail });
  const baseline = gateway(async () => Response.json(reply()));
  const actual = await observed.service.run("account", primary, request(false));
  const expected = await baseline.service.run("account", primary, request(false));
  assert.deepEqual(await actual.json(), await expected.json());
  assert.deepEqual(observed.financial(), baseline.financial());
});

test("all protocols persist correlated attempts and keep the same real PostgreSQL debit and release",
  { skip: !process.env.TEST_DATABASE_URL }, async () => {
    const totals = [];
    for (const enabled of [false, true]) {
      let sink!: PostgresInferenceMetrics;
      const records = new Recorder();
      const f = await fixture(false, undefined, undefined, { harness: {
        ...(enabled ? { inferenceMetrics: {
          record: (a) => { records.record(a); sink.record(a); },
          recordRequest: (r) => { records.recordRequest(r); sink.recordRequest(r); },
        } } : {}),
        sleep: async () => undefined,
      } });
      try {
        sink = new PostgresInferenceMetrics(f.store.pool);
        const user = await f.session();
        await f.seed(user.id, 10_000_000n);
        const message = { role: "user", content: privateMarker };
        f.state.onChatCompletion = () => f.state.calls === 1 ? Response.json({}, { status: 502 }) : undefined;
        const paths = [
          ["/v1/chat/completions", { model, messages: [message] }],
          ["/v1/responses", { model, input: message.content, stream: true }],
          ["/v1/messages", { model, messages: [message], max_tokens: 128 }],
        ] as const;
        const send = (path: string, body: object) => fetch(f.url + path, {
          method: "POST", headers: { ...user.headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
        });
        for (const [path, body] of paths) {
          const response = await send(path, body);
          assert.equal(response.status, 200);
          await response.text();
        }
        f.state.onChatCompletion = () => Response.json(reply());
        const rejected = await send("/v1/chat/completions", { model, messages: [message], stream: true });
        assert.equal(rejected.status, 502);

        const { rows: [settled] } = await f.store.pool.query<{ id: string }>(
          "SELECT id FROM usage_logs WHERE account_id = $1 ORDER BY created_at LIMIT 1", [user.id],
        );
        assert.ok(settled);
        await assert.rejects(f.store.settle(settled.id, user.id, model, usage, 1n, 1n), /Usage reservation missing/);

        const billing = await f.store.pool.query(`SELECT
          (SELECT balance_micros FROM accounts WHERE id = $1) AS balance,
          (SELECT count(*) FROM reservations WHERE account_id = $1) AS outstanding,
          (SELECT count(*) FROM usage_logs WHERE account_id = $1) AS usage_rows,
          (SELECT count(DISTINCT idempotency_key) FROM ledger_entries WHERE account_id = $1 AND type = 'USAGE_LLM') AS debit_keys,
          (SELECT SUM(amount_micros) FROM ledger_entries WHERE account_id = $1 AND type = 'USAGE_LLM') AS debits`, [user.id]);
        assert.equal(billing.rows[0].outstanding, "0");
        assert.equal(billing.rows[0].usage_rows, "3");
        assert.equal(billing.rows[0].debit_keys, "3");
        totals.push(billing.rows[0]);
        const stats = await sink.close();
        if (!enabled) continue;
        assert.equal(stats.persisted, 9);
        const requests = records.requests.map((r) => r.request_id);
        const { rows } = await f.store.pool.query(`SELECT a.request_id, a.ordinal, a.outcome, r.protocol, a.gateway_outcome,
          u.completion_tokens AS billed FROM inference_attempts a JOIN inference_requests r USING (request_id)
          LEFT JOIN usage_logs u ON u.id = r.request_id WHERE a.request_id = ANY($1::uuid[])
          ORDER BY r.protocol, a.outcome, a.ordinal`, [requests]);
        assert.equal(rows.length, 5);
        assert.equal(new Set(rows.map((r) => r.request_id + "/" + r.ordinal)).size, 5);
        assert.deepEqual(rows.map((r) => [r.protocol, r.outcome, r.billed]), [
          ["chat", "invalid_response", null], ["chat", "ok", 100], ["chat", "provider_error", 100],
          ["messages", "ok", 100], ["responses", "ok", 100],
        ]);
      } finally {
        await f.close();
      }
    }
    assert.deepEqual(totals[1], totals[0]);
  });
