import { spawnSync } from "node:child_process";
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const serviceName = "refillmx";
const moonshotUrl = "https://api.moonshot.ai/v1";
const [region, image] = process.argv.slice(2);
const secretNames = ["PEY_API_KEY", "PEY_WEBHOOK_SECRET", "DATABASE_URL", "UPSTREAM_LLM_API_KEY"];

function aws(args) {
  const env = { ...process.env, AWS_PAGER: "", AWS_CLI_AUTO_PROMPT: "off" };
  for (const name of secretNames) delete env[name];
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
  if (missing.length) throw new Error("Variables sin configurar: " + missing.join(", ") + ".");
  if (process.env.UPSTREAM_LLM_BASE_URL && process.env.UPSTREAM_LLM_BASE_URL !== moonshotUrl) {
    throw new Error("UPSTREAM_LLM_BASE_URL debe apuntar a Moonshot AI.");
  }
  const k3 = process.env.MOONSHOT_K3_ENABLED ?? "0";
  if (!["0", "1"].includes(k3)) throw new Error("MOONSHOT_K3_ENABLED debe ser 0 o 1.");
  const rawMaxTokens = process.env.MAX_COMPLETION_TOKENS?.trim() ?? "2048";
  const maxTokens = Number(rawMaxTokens);
  if (!/^\d+$/.test(rawMaxTokens) || !Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 4096) {
    throw new Error("MAX_COMPLETION_TOKENS debe ser un entero entre 1 y 4096.");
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
  const publicOrigin = new URL(service.url).origin;

  const response = await fetch(moonshotUrl + "/models", {
    headers: { Authorization: "Bearer " + process.env.UPSTREAM_LLM_API_KEY },
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error("Moonshot rechazó GET /v1/models con HTTP " + response.status + ".");
  const catalog = await response.json();
  const expectedModels = k3 === "1" ? ["kimi-k2.6", "kimi-k3"] : ["kimi-k2.6"];
  if (!Array.isArray(catalog.data) || expectedModels.some((id) => !catalog.data.some((model) => model?.id === id))) {
    throw new Error("La llave de Moonshot no ofrece todos los modelos configurados: " + expectedModels.join(", ") + ".");
  }
  console.log("Modelos confirmados en Moonshot", expectedModels.join(", "));

  const environment = Object.fromEntries(secretNames.map((name) => [name, process.env[name]]));
  Object.assign(environment, {
    PORT: "8787",
    PUBLIC_ORIGIN: publicOrigin,
    PEY_BASE_URL: "https://api.pey.mx",
    UPSTREAM_LLM_BASE_URL: moonshotUrl,
    MAX_COMPLETION_TOKENS: String(maxTokens),
    MOONSHOT_K3_ENABLED: k3,
    ...(bankAccountId ? { PEY_BANK_ACCOUNT_ID: bankAccountId } : {}),
  });
  for (const name of ["USD_TO_MXN_RATE", "MARKUP_MULTIPLIER"]) {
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
