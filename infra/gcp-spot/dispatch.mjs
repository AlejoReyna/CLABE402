import { execFileSync } from "node:child_process";

const [operation, confirmation, ...rest] = process.argv.slice(2);
const allowed = { verify: undefined, deploy: "--prepare-only", status: undefined, stop: "--confirm-stop" };
if (!Object.hasOwn(allowed, operation) || confirmation !== allowed[operation] || rest.length) {
  console.error("Uso: pnpm spot:verify | pnpm spot:deploy --prepare-only | pnpm spot:status | pnpm spot:stop --confirm-stop");
  process.exit(2);
}
// Solo el commit de main ya publicado. Nunca envía los archivos locales.
execFileSync("gh", ["workflow", "run", "deploy-gcp-spot.yml", "--ref", "main",
  "-f", "operation=" + operation, "-f", "confirmation=" + (confirmation ?? "read-only")], { stdio: "inherit" });
console.log("Solicitud enviada a GitHub Actions. Consulta el resultado con gh run list --workflow deploy-gcp-spot.yml");
