import assert from "node:assert/strict";
import { test } from "node:test";
import { WakingProvider } from "../src/adapters/gpu-waker.js";
import { WakeGuard, wakeRequester } from "../src/domain/wake-guard.js";

/** In-memory stand-in for PostgresStore.rate: `maximum` hits per scope. */
function memoryRate() {
  const hits = new Map<string, number>();
  return async (scope: string, maximum: number) => {
    const n = hits.get(scope) ?? 0;
    if (n >= maximum) return false;
    hits.set(scope, n + 1);
    return true;
  };
}

const as = <T>(account: string, ip: string, run: () => Promise<T>, priority = false) =>
  wakeRequester.run({ account, ip, priority: async () => priority }, run);

test("una cuenta solo puede prender la GPU fría N veces al día; los reintentos del mismo arranque cuentan una vez", async () => {
  let clock = 0;
  const guard = new WakeGuard(memoryRate(), 2, 10, 15 * 60_000, () => clock);
  assert.equal(await as("a", "ip1", () => guard.allow()), true);
  clock += 60_000;
  assert.equal(await as("a", "ip1", () => guard.allow()), true, "mismo arranque");
  clock += 20 * 60_000;
  assert.equal(await as("a", "ip1", () => guard.allow()), true, "segundo arranque");
  clock += 20 * 60_000;
  assert.equal(await as("a", "ip1", () => guard.allow()), false, "tercer arranque: fuera del tope");
  assert.equal(guard.deniedRecently("a"), true);
  assert.equal(guard.deniedRecently("b"), false);
  assert.equal(await as("b", "ip1", () => guard.allow()), true, "otra cuenta tiene su propio tope");
});

test("el tope por red frena a quien abre muchas cuentas; jueces y pagos no cuentan", async () => {
  let clock = 0;
  const guard = new WakeGuard(memoryRate(), 5, 2, 15 * 60_000, () => clock);
  assert.equal(await as("a", "net", () => guard.allow()), true);
  assert.equal(await as("b", "net", () => guard.allow()), true);
  assert.equal(await as("c", "net", () => guard.allow()), false);
  assert.equal(await as("juez", "net", () => guard.allow(), true), true, "carril de jueces");
  assert.equal(await guard.allow(), true, "sin cuenta (webhook de pago, admin)");
});

test("0 en el tope quiere decir sin límite", async () => {
  const guard = new WakeGuard(memoryRate(), 0, 0);
  for (let i = 0; i < 20; i++) assert.equal(await as("x" + i, "net", () => guard.allow()), true);
});

function coldVllm() {
  return { async complete() { return new Response("{}", { status: 503 }); }, async warmup() { return false; } };
}

test("con el tope agotado la GPU sigue apagada y el gateway lo sabe por la cabecera", async () => {
  let wakes = 0;
  const provider = new WakingProvider(coldVllm(), { wake: () => { wakes++; } }, 3000, 60_000, () => 1_000_000,
    async () => false);
  const response = await provider.complete({} as never, "x", 10);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("X-Gpu-Wake"), "limited");
  assert.equal(wakes, 0);
  assert.equal(await provider.warmup(), false);
  assert.equal(wakes, 0);
});

test("si otra persona ya la está prendiendo, unirse a ese arranque no gasta el tope", async () => {
  let wakes = 0;
  let asked = 0;
  const now = 10_000_000;
  const waker = { wake: () => { wakes++; }, lastStart: { at: new Date(now - 60_000) } };
  const provider = new WakingProvider(coldVllm(), waker, 3000, 60_000, () => now, async () => { asked++; return false; });
  const response = await provider.complete({} as never, "x", 10);
  assert.equal(response.headers.get("X-Gpu-Wake"), null);
  assert.equal(asked, 0);
  assert.equal(wakes, 1);
});

test("el chat contesta 429 gpu_wake_limited y ofrece el otro modelo cuando la cuenta ya no puede prender la GPU", async () => {
  const { fixture } = await import("./fixture.js");
  const { ChatGateway } = await import("../src/application/chat.js");
  const { catalog } = await import("../src/domain/catalog.js");
  const env = await fixture(true);
  try {
    const { id } = await env.session();
    await env.seed(id, 5_000_000n);
    const limited = { async complete() { return new Response(null, { status: 503, headers: { "X-Gpu-Wake": "limited" } }); } };
    const gateway = new ChatGateway(env.store, limited as never, async () => null, 19_770_000n, 1_200_000n);
    const [gpu] = catalog(19_770_000n, 1_200_000n);
    const response = await gateway.run(id, gpu!, { model: gpu!.public.id, messages: [{ role: "user", content: "hola" }] } as never,
      { alternativeModelId: "qwen3-next-80b-a3b" });
    assert.equal(response.status, 429);
    const body = await response.json() as { error: { code: string; alternative_model?: string } };
    assert.equal(body.error.code, "gpu_wake_limited");
    assert.equal(body.error.alternative_model, "qwen3-next-80b-a3b");
    const balance = await env.store.snapshot(id);
    assert.equal(balance.balance_mxn, "5.000000", "no cobra ni deja reservas");
  } finally {
    await env.close();
  }
});
