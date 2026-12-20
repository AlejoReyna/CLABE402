#!/usr/bin/env bash
# Las variables de la prueba deben desaparecer al salir del subshell.
# shellcheck disable=SC2030,SC2031
set -euo pipefail
umask 077
cd "$(dirname "$0")"
export CHECKPOINT_DISABLE=1 TF_IN_AUTOMATION=1
[[ -n "${TF_VAR_folder_id:-}" ]] || unset TF_VAR_folder_id
case "${1:-check}" in
  status|stop)
    if [[ "$1" == stop && "${SPOT_CONFIRM:-}" != --confirm-stop ]]; then exit 2; fi
    exec node inventory.mjs "$1"
    ;;
  check|deploy) ;;
  *) echo 'Operación no permitida' >&2; exit 2 ;;
esac

terraform fmt -check -recursive
terraform init -backend=false -input=false -lockfile=readonly
terraform validate
terraform test -no-color
node --test ../gcp-gpu/spot/control.test.mjs deploy.test.mjs
node --permission --allow-fs-read=../gcp-gpu/spot ../gcp-gpu/spot/simular.mjs
# Plan sobre estado vacío sin credenciales ni acceso a servicios de Google.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
(
  export TF_VAR_project_id=clabe402-spot-local TF_VAR_billing_account=000000-000000-000000
  export TF_VAR_start_date=2026-12-19 TF_VAR_mxn_per_usd=19.65
  export TF_VAR_boot_image=projects/deeplearning-platform-release/global/images/test-only
  export TF_VAR_operations_principal=principalSet://iam.googleapis.com/projects/123456789/locations/global/workloadIdentityPools/example/attribute.repository_id/123456789
  export GOOGLE_OAUTH_ACCESS_TOKEN=offline-only HTTPS_PROXY=http://127.0.0.1:1 HTTP_PROXY=http://127.0.0.1:1 NO_PROXY=
  unset GOOGLE_APPLICATION_CREDENTIALS GOOGLE_CREDENTIALS GOOGLE_IMPERSONATE_SERVICE_ACCOUNT GOOGLE_CLOUD_PROJECT TF_VAR_folder_id
  terraform plan -input=false -lock=false -refresh=false -out="$work/offline" -no-color >/dev/null
  terraform show -json "$work/offline" | node policy.mjs
)
if [[ "${1:-check}" == check ]]; then
  echo 'Plan de referencia local sin lectura del estado remoto. No se aplicaron cambios.'
  exit 0
fi

[[ "${CLOUD_ENABLED:-}" == true && "${SPOT_CONFIRM:-}" == --prepare-only && "${GITHUB_REF:-}" == refs/heads/main && "${GITHUB_ACTIONS:-}" == true ]] ||
  { echo 'El despliegue requiere el workflow protegido de main' >&2; exit 2; }
: "${TF_VAR_project_id:?}" "${TF_VAR_billing_account:?}" "${SPOT_STATE_BUCKET:?}"
: "${TF_VAR_start_date:?}" "${TF_VAR_mxn_per_usd:?}" "${TF_VAR_boot_image:?}"
[[ "$TF_VAR_project_id" =~ ^clabe402-spot-[a-z0-9]{5,16}$ && "$SPOT_STATE_BUCKET" =~ ^[a-z0-9][a-z0-9.-]+$ ]]
[[ "$TF_VAR_billing_account" =~ ^[A-Z0-9]{6}-[A-Z0-9]{6}-[A-Z0-9]{6}$ ]]
[[ "$TF_VAR_boot_image" =~ ^projects/deeplearning-platform-release/global/images/[a-z0-9-]+$ ]]
: "${TF_VAR_operations_principal:?}"
node -e '
  const start = Date.parse(process.env.TF_VAR_start_date + "T00:00:00Z");
  if (!(start <= Date.now() && Date.now() < start + 30 * 86400000)) throw Error("Fuera del período de preparación");
'
account=$(gcloud billing accounts describe "$TF_VAR_billing_account" --quiet --format=json)
node -e 'const a=JSON.parse(require("fs").readFileSync(0)); if (!a.open || a.currencyCode!=="MXN") throw Error("Facturación no verificada en MXN")' <<<"$account"
gcloud compute images describe "${TF_VAR_boot_image##*/}" --project=deeplearning-platform-release --format=none --quiet
# Backend inyectado solo en la copia efímera. No hay fallback a estado local.
cp ./*.tf .terraform.lock.hcl startup.sh "$work/"
printf 'terraform {\n backend "gcs" {}\n}\n' > "$work/backend.tf"
terraform -chdir="$work" init -input=false -lockfile=readonly \
  -backend-config="bucket=$SPOT_STATE_BUCKET" -backend-config="prefix=clabe402/spot/$TF_VAR_project_id"
terraform -chdir="$work" plan -lock-timeout=90s -input=false -out=approved.tfplan
terraform -chdir="$work" show -json approved.tfplan | node policy.mjs
terraform -chdir="$work" apply -lock-timeout=90s -input=false approved.tfplan
node inventory.mjs verify
echo "Plantilla preparada. Activación bloqueada."
