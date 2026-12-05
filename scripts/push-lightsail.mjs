import { spawnSync } from "node:child_process";

function stdout(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  if (result.status !== 0) throw new Error("No se pudo preparar " + command + " para subir la imagen.");
  return result.stdout.trim();
}

const [region, image] = process.argv.slice(2);
if (!region || !image) {
  console.error("Uso: node scripts/push-lightsail.mjs <región> <imagen-local>");
  process.exit(1);
}

try {
  const credentials = JSON.parse(stdout("aws", ["configure", "export-credentials", "--format", "process"]));
  const dockerHost = process.env.DOCKER_HOST || stdout("docker",
    ["context", "inspect", "--format", '{{(index .Endpoints "docker").Host}}']);
  const env = {
    ...process.env,
    DOCKER_HOST: dockerHost,
    AWS_ACCESS_KEY_ID: credentials.AccessKeyId,
    AWS_SECRET_ACCESS_KEY: credentials.SecretAccessKey,
    AWS_EC2_METADATA_DISABLED: "true",
  };
  if (credentials.SessionToken) env.AWS_SESSION_TOKEN = credentials.SessionToken;

  const push = spawnSync("aws", ["lightsail", "push-container-image", "--service-name", "refillmx",
    "--label", "app", "--image", image, "--region", region], { env, stdio: "inherit" });
  process.exitCode = push.status ?? 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : "No se pudo subir la imagen.");
  process.exitCode = 1;
}
