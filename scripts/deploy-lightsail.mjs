import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const serviceName = "refillmx";
const defaultModelId = "Qwen/Qwen3.6-35B-A3B-FP8";
const [region, image] = process.argv.slice(2);
const secretNames = ["PEY_API_KEY", "PEY_WEBHOOK_SECRET", "DATABASE_URL", "UPSTREAM_LLM_API_KEY"];
// Optional secrets are passed through when set, and kept out of the aws CLI environment like the required ones.
const optionalSecretNames = ["ADMIN_TOKEN", "ADMIN_2FA_EMAIL", "ADMIN_2FA_FROM_EMAIL", "WEB_SEARCH_API_KEY", "UPSTREAM_SECONDARY_API_KEY", "UPSTREAM_EXTRA_MODELS", "GCP_SERVICE_ACCOUNT_JSON"];

function aws(args) {
  const env = { ...process.env, AWS_PAGER: "", AWS_CLI_AUTO_PROMPT: "off" };
  for (const name of [...secretNames, ...optionalSecretNames]) delete env[name];
  const result = spawnSync("aws", args, { encoding: "utf8", env, timeout: 60_000 });
  if (result.status !== 0) {
    const code = result.stderr?.match(/An error occurred \(([A-Za-z0-9_]+)\)/)?.[1];
    throw new Error("AWS no completó " + args[1] + (code ? " (" + code + ")." : "."));
  }
  return JSON.parse(result.stdout);
}

async function deploy() {
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(region ?? "") || !/^:refillmx\.[a-z0-9-]+\.[1-9]\d*$/.test(image ?? "")) {
    throw new Error("Uso: node --env-file=.env.production scripts/deploy-lightsail.mjs <región> <:refillmx.etiqueta.versión>");
  }
  const missing = secretNames.filter((name) => !process.env[name]?.trim());
  if (process.env.ADMIN_TOKEN) {
    for (const name of ["ADMIN_2FA_EMAIL", "ADMIN_2FA_FROM_EMAIL"]) if (!process.env[name]?.trim()) missing.push(name);
  }
  if (missing.length) throw new Error("Variables sin configurar: " + missing.join(", ") + ".");
  const upstreamUrl = process.env.UPSTREAM_LLM_BASE_URL?.trim().replace(/\/$/, "");
  if (!upstreamUrl || !upstreamUrl.startsWith("https://")) {
    throw new Error("UPSTREAM_LLM_BASE_URL debe ser una URL HTTPS válida del servidor vLLM.");
  }
  const upstreamModelId = process.env.UPSTREAM_MODEL_ID?.trim() || defaultModelId;
  const rawTimeout = process.env.UPSTREAM_TIMEOUT_MS?.trim() ?? "180000";
  const timeoutMs = Number(rawTimeout);
  if (!/^\d+$/.test(rawTimeout) || !Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 600_000) {
    throw new Error("UPSTREAM_TIMEOUT_MS debe ser un entero entre 1000 y 600000.");
  }
  const rawMaxTokens = process.env.MAX_COMPLETION_TOKENS?.trim() || "16384";
  const maxTokens = Number(rawMaxTokens);
  if (!/^\d+$/.test(rawMaxTokens) || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 16_384) {
    throw new Error("MAX_COMPLETION_TOKENS debe ser un entero entre 1 y 16384.");
  }
  const bankAccountId = process.env.PEY_BANK_ACCOUNT_ID?.trim();
  if (bankAccountId && !/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(bankAccountId)) {
    throw new Error("PEY_BANK_ACCOUNT_ID debe ser un ULID válido.");
  }

  const service = aws(["lightsail", "get-container-services", "--region", region,
    "--service-name", serviceName, "--query", "containerServices[0].{url:url,state:state}", "--output", "json"]);
  if (!service || !["READY", "RUNNING"].includes(service.state)) {
    throw new Error("El servicio refillmx todavía no admite un despliegue.");
  }
  // PUBLIC_ORIGIN (a GitHub variable) is the custom domain once one is attached; otherwise the Lightsail URL.
  const customOrigin = process.env.PUBLIC_ORIGIN?.trim();
  if (customOrigin && !customOrigin.startsWith("https://")) throw new Error("PUBLIC_ORIGIN debe ser una URL HTTPS.");
  const publicOrigin = customOrigin ? new URL(customOrigin).origin : new URL(service.url).origin;
  const inviteRequired = process.env.INVITE_REQUIRED?.trim() || "0";
  if (!["0", "1"].includes(inviteRequired)) throw new Error("INVITE_REQUIRED debe ser 0 o 1.");

  if (process.env.SPOT_PREPARE_ONLY === "1") {
    console.log("Preparación Spot bloqueada. Se omite la petición al servidor de inferencia.");
  } else try {
    const response = await fetch(upstreamUrl + "/models", {
      headers: { Authorization: "Bearer " + process.env.UPSTREAM_LLM_API_KEY },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (response.ok) {
      const catalog = await response.json();
      const hasModel = Array.isArray(catalog.data) && catalog.data.some((model) => model?.id === upstreamModelId);
      if (hasModel) console.log("Modelo confirmado en vLLM:", upstreamModelId);
      else console.warn("Aviso: GET /models no listó", upstreamModelId, "(verifica UPSTREAM_MODEL_ID).");
    } else {
      console.warn("Aviso: el servidor vLLM respondió HTTP", response.status, "(posible arranque en frío de GPU).");
    }
  } catch {
    console.warn("Aviso: no se recibió respuesta inmediata de GET /models (la GPU dedicada puede estar arrancando).");
  }

  const environment = Object.fromEntries(secretNames.map((name) => [name, process.env[name]]));
  Object.assign(environment, {
    PORT: "8787",
    PUBLIC_ORIGIN: publicOrigin,
    PEY_BASE_URL: "https://api.pey.mx",
    UPSTREAM_LLM_BASE_URL: upstreamUrl,
    UPSTREAM_MODEL_ID: upstreamModelId,
    UPSTREAM_TIMEOUT_MS: String(timeoutMs),
    MAX_COMPLETION_TOKENS: String(maxTokens),
    INVITE_REQUIRED: inviteRequired,
    ...(bankAccountId ? { PEY_BANK_ACCOUNT_ID: bankAccountId } : {}),
  });
  for (const name of [
    "UPSTREAM_MODEL_MAX_CONTEXT", "USD_TO_MXN_RATE", "MARKUP_MULTIPLIER", "MIN_CHAT_RESERVE_MXN", "ALLOW_TEST_CENT",
    "UPSTREAM_MODEL_INPUT_USD", "UPSTREAM_MODEL_OUTPUT_USD",
    "UPSTREAM_SECONDARY_MODEL_ID", "UPSTREAM_SECONDARY_PUBLIC_ID",
    "UPSTREAM_SECONDARY_INPUT_USD", "UPSTREAM_SECONDARY_OUTPUT_USD",
    "UPSTREAM_SECONDARY_BASE_URL", "UPSTREAM_SECONDARY_LABEL",
    "UPSTREAM_SECONDARY_PROVIDER", "UPSTREAM_SECONDARY_REGION", "UPSTREAM_SECONDARY_VISION", "UPSTREAM_SECONDARY_STREAM", "UPSTREAM_SECONDARY_SERVER_TOOLS",
    "PRIORITY_CAMPAIGNS", "PRIORITY_RATE_PER_MINUTE", "PUBLIC_GPU_MAX_INFLIGHT", "PUBLIC_GPU_MAX_INFLIGHT_PER_ACCOUNT",
    // Tope de personas activas en la GPU, con lugares para jueces y para el dueño (docs/tope-usuarios-gpu.md).
    "GPU_ACTIVE_USERS_MAX", "GPU_ACTIVE_USERS_JUDGE_SEATS", "GPU_ACTIVE_USERS_OWNER_SEATS", "GPU_ACTIVE_USERS_IDLE_SECONDS",
    "GPU_OWNER_ACCOUNT_IDS", "GPU_ACTIVE_USERS_MODELS",
    "GPU_INSTANCE_ID", "GPU_AWS_REGION", "GPU_AWS_ACCESS_KEY_ID", "GPU_AWS_SECRET_ACCESS_KEY", "GPU_CLOUD_RUN_SERVICE", "GCP_WIF_CONFIG",
    "INFERENCE_PROVIDER", "GPU_MODEL", "PROJECT_ABOUT", "UPSTREAM_VISION_ENABLED", "WEB_SEARCH_ENABLED", "WEB_SEARCH_MAX_PER_REQUEST", "WEB_SEARCH_PRICE_USD",
    "RESUMABLE_STREAMS_MAX", "RESUMABLE_STREAM_MAX_BYTES",
    // Acceso anticipado: vencimiento, topes de saldo regalado y límites de cuentas de prueba (todas opcionales).
    "VOUCHER_ACCESS_HOURS", "PROMO_BUDGET_MXN_DAY", "PROMO_BUDGET_MXN_TOTAL", "EARLY_ACCESS_ENABLED", "EARLY_ACCESS_BONUS_MXN",
    "EARLY_ACCESS_DAILY", "EARLY_ACCESS_SLOTS", "TRIAL_MAX_INFLIGHT", "TRIAL_RATE_PER_MINUTE", "TRIAL_MAX_COMPLETION_TOKENS", "TRIAL_WAKES_GPU", "VOUCHER_MAX_PER_IP_DAY",
    "CLI_NPX_ENABLED", "CHAT_VISIBLE_MODELS", "UPSTREAM_EXTRA_TIMEOUT_MS", "CHAT_DEFAULT_MODEL",
    // Registro con correo (correo -> código -> plataforma, saldo $0.00): apagado si falta EMAIL_LOGIN_ENABLED=1.
    "EMAIL_LOGIN_ENABLED", "EMAIL_LOGIN_FROM_EMAIL", "EMAIL_LOGIN_SIGNUPS_PER_IP_DAY",
    ...optionalSecretNames,
  ]) {
    if (process.env[name]) environment[name] = process.env[name];
  }

  const payload = {
    serviceName,
    containers: { web: { image, ports: { "8787": "HTTP" }, environment } },
    publicEndpoint: {
      containerName: "web",
      containerPort: 8787,
      healthCheck: { path: "/health", successCodes: "200", intervalSeconds: 15, timeoutSeconds: 5 },
    },
  };
  const directory = mkdtempSync(join(tmpdir(), "refillmx-lightsail-"));
  const file = join(directory, "deployment.json");
  try {
    writeFileSync(file, JSON.stringify(payload), { mode: 0o600, flag: "wx" });
    const deployment = aws(["lightsail", "create-container-service-deployment", "--region", region,
      "--cli-input-json", "file://" + file,
      "--query", "containerService.{name:containerServiceName,state:state,version:nextDeployment.version}",
      "--output", "json"]);
    console.log("Despliegue enviado", JSON.stringify(deployment));
  } finally {
    try { unlinkSync(file); } catch (error) { if (error.code !== "ENOENT") throw error; }
    rmdirSync(directory);
  }
}

try {
  await deploy();
} catch (error) {
  console.error(error instanceof Error ? error.message : "No se pudo enviar el despliegue.");
  process.exitCode = 1;
}
