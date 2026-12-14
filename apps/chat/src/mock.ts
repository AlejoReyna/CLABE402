/* Demo build only (VITE_MOCK=1): a fake gateway inside the page so the UI can be clicked through without a server.
 * Nothing leaves the browser. The CoDi payment is simulated a few seconds after the QR appears. */
const PAY_AFTER_MS = 8000;
const m = (n: number) => n.toFixed(6);
const models = [
  { id: "qwen3.6-35b-a3b", object: "model", created: 0, owned_by: "refillmx", label: "Qwen 3.6", max_output_tokens: 2048,
    pricing_mxn_per_million: { input: "9.490000", output: "28.470000" } },
  { id: "qwen3.8-27b", object: "model", created: 0, owned_by: "refillmx", label: "Qwen 3.8", max_output_tokens: 2048,
    pricing_mxn_per_million: { input: "28.470000", output: "85.410000" } },
];
type Charge = { id: string; method: "qr" | "push"; amount_mxn: string; status: "PENDING" | "PAID"; qr_payload: string | null; payment_url: null; expires_at: string };
/* The GPU starts cold and takes GPU_BOOT_MS after the first payment, so the demo shows "GPU arrancando… → GPU lista". */
const GPU_BOOT_MS = 14_000;
const state = {
  balance: 0,
  pending: null as Charge | null,
  usage: new Map<string, { requests: number; prompt: number; completion: number; cost: number }>(),
  charges: new Map<string, Charge>(),
  gpuReadyAt: Infinity,
};

const replies: [RegExp, string][] = [
  [/fotos[ií]ntesis/i, "La **fotosíntesis** es la forma en que las plantas hacen su propia comida usando la luz del sol.\n\n1. Las hojas atrapan la luz.\n2. Las raíces suben agua.\n3. Del aire toman dióxido de carbono.\n\nCon eso fabrican azúcar para crecer y sueltan oxígeno. Ejemplo: si pones un frijol en un vaso con algodón junto a la ventana, verás que crece inclinado hacia la luz."],
  [/correo|mensaje|escrib/i, "Claro. Aquí va una propuesta:\n\n**Asunto:** Solicitud de prórroga\n\nHola, profesora. Le escribo para pedirle unos días más para entregar el proyecto final. Tuve un contratiempo esta semana y quiero entregarle un trabajo bien hecho. ¿Sería posible entregarlo el lunes?\n\nMuchas gracias por su comprensión.\n\n¿Quieres que lo haga más formal o más corto?"],
  [/c[oó]digo|python|error|funci[oó]n/i, "Si me pegas el código te digo exactamente qué falla. Mientras, un error muy común en Python es olvidar convertir lo que lee `input()`:\n\n```python\nedad = int(input(\"¿Cuántos años tienes? \"))\nprint(edad + 1)\n```\n\nSin `int(...)`, `input()` regresa texto y la suma truena."],
  [/tradu|ingl[eé]s/i, "Con gusto. Pégame el texto y te lo traduzco con un tono natural, no palabra por palabra. Por ejemplo:\n\n- «¿Me echas la mano?» → *Can you give me a hand?*\n- «Ahorita lo hago» → *I'll do it in a bit.*"],
];
const answer = (text: string) => replies.find(([re]) => re.test(text))?.[1] ??
  "¡Buena pregunta! Esta es una demo con respuestas de ejemplo: en la versión real te responde el modelo Qwen. Prueba los atajos de Estudiar, Escribir, Programar o Traducir.";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const error = (status: number, code: string, message: string, extra = {}) => json({ error: { message, code, type: "x", ...extra } }, status);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function newCharge(amount: number, push = false): Charge {
  const charge: Charge = { id: crypto.randomUUID(), method: push ? "push" : "qr", amount_mxn: m(amount), status: "PENDING",
    qr_payload: push ? null : "DEMO-REFILLMX-CODI-" + amount + "-" + Date.now(), payment_url: null,
    expires_at: new Date(Date.now() + 6 * 60_000).toISOString() };
  state.charges.set(charge.id, charge);
  state.pending = charge;
  setTimeout(() => {
    if (charge.status !== "PENDING" || state.pending?.id !== charge.id) return;
    charge.status = "PAID";
    state.balance += amount;
    state.pending = null;
    if (state.gpuReadyAt === Infinity) state.gpuReadyAt = Date.now() + GPU_BOOT_MS;
  }, PAY_AFTER_MS);
  return charge;
}

function snapshot() {
  return { handle: "anon-demo", routing_mode: "manual", balance_mxn: m(state.balance), low_balance_threshold_mxn: m(5),
    recent: [], pending_charge: state.pending, event_cursor: "0",
    usage_stats: { samples: 0, avg_cost_mxn: m(0), last: null } };
}

/** Server tool steps the mock narrates, same frames as the gateway's live events (tool_start/tool_end). */
type MockTool = { name: string; args: Record<string, string>; results: number; ms: number; source?: { title: string; url: string } };

function mockTools(prompt: string, webOn: boolean): MockTool[] {
  const tools: MockTool[] = [];
  if (webOn && /\b(hoy|actual|precio|clima|noticia|busca|último|ultima|2026)\b/i.test(prompt)) {
    tools.push({ name: "web_search", args: { query: prompt.slice(0, 80) }, results: 5, ms: 1100,
      source: { title: "Banco de México · Indicadores", url: "https://www.banxico.org.mx/tipcamb/main.do" } });
    tools.push({ name: "web_fetch", args: { url: "https://www.banxico.org.mx/tipcamb/main.do" }, results: 1, ms: 800 });
  }
  const math = /(\d+(?:\.\d+)?\s*[-+*/^%]\s*\d+(?:\.\d+)?)/.exec(prompt);
  if (math) tools.push({ name: "calculate", args: { expression: math[1]! }, results: 0, ms: 40 });
  return tools;
}

function stream(text: string, model: string, cost: number, tools: MockTool[] = []) {
  const encoder = new TextEncoder();
  const words = text.split(/(\s+)/);
  const event = (payload: object) => encoder.encode("data: " + JSON.stringify({ object: "clabe402.event", ...payload }) + "\n\n");
  return new ReadableStream({
    async start(controller) {
      await sleep(tools.length ? 700 : 400); // the model deciding what to do
      let id = 0;
      for (const tool of tools) {
        id++;
        const domain = tool.args.url ? new URL(tool.args.url).hostname : undefined;
        controller.enqueue(event({ type: "tool_start", name: tool.name, ...tool.args, ...(domain ? { domain } : {}), id }));
        await sleep(tool.ms);
        controller.enqueue(event({ type: "tool_end", id, name: tool.name, ok: true, results: tool.results, live: true, ms: tool.ms }));
        await sleep(500); // the model reading the result
      }
      for (const word of words) {
        controller.enqueue(encoder.encode("data: " + JSON.stringify({ choices: [{ delta: { content: word } }] }) + "\n\n"));
        await sleep(18);
      }
      const sources = tools.flatMap((t) => t.source ? [t.source] : []);
      if (sources.length) controller.enqueue(event({ type: "sources", items: sources }));
      const prompt = 300, completion = Math.round(text.length / 4);
      controller.enqueue(encoder.encode("data: " + JSON.stringify({ choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion } }) + "\n\n"));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      const row = state.usage.get(model) ?? { requests: 0, prompt: 0, completion: 0, cost: 0 };
      row.requests++; row.prompt += prompt; row.completion += completion; row.cost += cost;
      state.usage.set(model, row);
      controller.close();
    },
  });
}

export function install() {
  window.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, location.href);
    const path = url.pathname.replace(/^.*?\/v1\//, "/v1/");
    const method = (init.method ?? "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body || "{}") : {};
    await sleep(180);
    if (path === "/v1/models") return json({ object: "list", data: models });
    if (path === "/v1/public/chat-models") {
      return json({ object: "list", default: models[0]!.id, data: models.map((model, index) => ({ ...model, name: model.label,
        available: true, default: index === 0, tier: index === 0 ? "primary" : "managed" })) });
    }
    if (path === "/v1/public/config") return json({ allow_test_cent: false, cli_npx: true, email_login: true });
    if (path === "/v1/early-access/status") return json({ codi_open: true, slots_taken: { voucher: false, qr: false, push: false } });
    if (path === "/v1/account/access") {
      if (!new Headers(init.headers).get("Authorization")) return error(401, "invalid_api_key", "Proporciona una clave válida.");
      const level = state.balance >= 0.1 ? "active" : "insufficient_balance";
      return json({ state: level, balance_mxn: m(state.balance), trial: null, can_chat: level === "active", can_topup: true });
    }
    if (path === "/v1/demo/session" && method === "POST") return json({ api_key: "sk-refill-" + "d".repeat(43), handle: "anon-demo" }, 201);
    if (path === "/v1/account/balance") return json(snapshot());
    if (path === "/v1/account/usage/today") {
      const rows = [...state.usage].map(([model, r]) => ({ model, requests: r.requests, prompt_tokens: r.prompt,
        completion_tokens: r.completion, cost_mxn: m(r.cost) }));
      return json({ total_mxn: m(rows.reduce((s, r) => s + Number(r.cost_mxn), 0)), models: rows });
    }
    if (path === "/v1/auth/email/request-code" && method === "POST") {
      return json({ sent: true, email_masked: String(body.email ?? "").replace(/^(.).*@/, "$1***@"), expires_in_minutes: 10 }, 202);
    }
    if (path === "/v1/auth/email/verify-code" && method === "POST") {
      if (String(body.code ?? "") !== "123456") return error(401, "invalid_code", "El código no es válido o ya venció.");
      state.balance = 0;
      return json({ api_key: "sk-refill-" + "e".repeat(43), handle: "mail-demo", balance_mxn: "0.00", created: true }, 201);
    }
    if (path === "/v1/account/email") return error(501, "email_not_available", "Muy pronto podrás guardar tu saldo con tu correo.");
    if (path === "/v1/vouchers/redeem") {
      if (!/^RFL-?[\w-]{4,}/i.test(String(body.code ?? ""))) return error(404, "voucher_not_found", "Ese código no existe.");
      state.balance = 50;
      if (state.gpuReadyAt === Infinity) state.gpuReadyAt = Date.now() + GPU_BOOT_MS;
      return json({ api_key: "sk-refill-" + "v".repeat(43), handle: "anon-voucher", balance_mxn: m(50) }, 201);
    }
    if (path === "/v1/charges/codi" || path === "/v1/charges/codi/fund") {
      return json(newCharge(Number(body.amount_mxn ?? 20), body.method === "push"), 201);
    }
    if (path === "/v1/gpu/status") {
      const now = Date.now();
      const since = state.gpuReadyAt === Infinity ? null : new Date(state.gpuReadyAt - GPU_BOOT_MS).toISOString();
      const gpu = state.gpuReadyAt === Infinity ? "off" : now >= state.gpuReadyAt ? "ready"
        : now >= state.gpuReadyAt - GPU_BOOT_MS / 2 ? "loading" : "starting";
      return json({ state: gpu, since, normal_seconds: GPU_BOOT_MS / 1000, checked_at: new Date(now).toISOString() });
    }
    if (path === "/v1/warmup") {
      return json({ status: Date.now() >= state.gpuReadyAt ? "ready" : "warming", model: models[0]!.id,
        checked_at: new Date().toISOString() }, 202);
    }
    if (path.startsWith("/v1/public/charges/")) {
      const charge = state.charges.get(path.split("/").pop()!);
      return charge ? json(charge) : error(404, "not_found", "No se encontró este cobro.");
    }
    if (path === "/v1/gifts") {
      const amount = Number(body.amount_mxn ?? 20);
      if (state.balance < amount) return error(402, "insufficient_balance", "Saldo disponible insuficiente para enviar este regalo.");
      state.balance -= amount;
      return json({ gift_id: crypto.randomUUID(), amount_mxn: m(amount), balance_mxn: m(state.balance),
        recipient_email: body.recipient_email, recipient_handle: body.recipient_handle, email_dispatched: true }, 201);
    }
    if (path === "/v1/chat/completions") {
      const model = String(body.model);
      const pro = model.includes("3.8");
      const lastContent = body.messages?.at(-1)?.content;
      const lastText = Array.isArray(lastContent)
        ? lastContent.map((p: any) => p.type === "text" ? p.text : p.type === "image_url" ? "[imagen]" : "").join(" ")
        : String(lastContent ?? "");
      const text = answer(lastText);
      const cost = (300 * (pro ? 28.47 : 9.49) + (text.length / 4) * (pro ? 85.41 : 28.47)) / 1_000_000;
      if (state.balance < 0.05) {
        return error(402, "payment_required", "Recarga saldo.", { balance_mxn: m(state.balance), charge: newCharge(20) });
      }
      state.balance = Math.max(0, state.balance - cost);
      const webOn = Array.isArray(body.tools) && body.tools.some((t: any) => t?.function?.name === "web_search") || body.clabe402_web === true;
      return new Response(stream(text, model, cost, mockTools(lastText, webOn)), { headers: { "Content-Type": "text/event-stream" } });
    }
    return error(404, "not_found", "No existe en la demo.");
  };
  const badge = document.createElement("div");
  badge.className = "demo-badge";
  badge.textContent = "Demo con datos simulados · el pago CoDi se confirma solo a los 8 s y la GPU tarda 14 s";
  document.body.append(badge);
}
