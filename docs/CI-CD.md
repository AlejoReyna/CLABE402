# CI/CD

Tres workflows en `.github/workflows/`:

| Workflow | Cuándo corre | Qué hace |
| --- | --- | --- |
| `ci.yml` | Cada PR, manual, y antes de cada deploy | Typecheck y build del monorepo, migraciones y tests de la API contra PostgreSQL 16 (con Playwright), `cargo test` de Kubo, y build de la imagen Docker. Clippy y rustfmt corren como informativos. |
| `deploy-api.yml` | Push a `main` (excepto cambios solo de escritorio o docs), o manual | Corre CI completo. Si pasa, construye la imagen, la sube a Lightsail, ejecuta `scripts/deploy-lightsail.mjs`, espera a que el despliegue quede `ACTIVE` y prueba `GET /health`. |
| `release-desktop.yml` | Tags `v*`, o manual | Compila los instaladores de macOS, Windows y Linux. En un tag, verifica que coincida con la versión de `tauri.conf.json` y los sube a un release borrador. |

## Configuración en GitHub (una sola vez)

1. **Settings → Environments → New environment → `production`.** Opcional: agrega reglas de revisión si quieres aprobar cada deploy a mano.
2. En el environment `production`, agrega estos **secrets**:
   - `DATABASE_URL` (con `sslmode=verify-full&sslrootcert=/app/ca/aws-rds-global.pem` para la base de Lightsail)
   - `PEY_API_KEY`
   - `PEY_WEBHOOK_SECRET`
   - `UPSTREAM_LLM_API_KEY`
3. En el mismo environment, agrega estas **variables**:
   - `AWS_REGION` (la región del servicio `refillmx`)
   - `AWS_DEPLOY_ROLE_ARN` (ver la siguiente sección)
   - `UPSTREAM_LLM_BASE_URL` (URL HTTPS `/v1` del servidor vLLM en Modal)
   - Opcionales: `UPSTREAM_MODEL_ID`, `UPSTREAM_TIMEOUT_MS`, `PEY_BANK_ACCOUNT_ID`, `MAX_COMPLETION_TOKENS`, `USD_TO_MXN_RATE`, `MARKUP_MULTIPLIER`

El workflow nunca escribe los secretos en disco ni en los logs. El script de despliegue los pasa a Lightsail y los quita del entorno de cada llamada a `aws`.

## Acceso por invitación y vouchers pagados

- Variable `INVITE_REQUIRED=1` esconde todo el sitio detrás de un voucher canjeado. Sin ella (o con `0`) el sitio es público. Dejan pasar siempre `/health`, `/webhooks/pey` y `/v1/vouchers/redeem`; el CLI entra con `Authorization: Bearer <api_key>`.
- Variable `PUBLIC_ORIGIN` (por ejemplo `https://vitalik-satoshi.getanepub.com`): el origen público. Si falta, el despliegue usa la URL de Lightsail. Define los enlaces de pago, los correos de regalo y CORS.
- Secret `ADMIN_TOKEN` (32 caracteres o más): habilita `POST /v1/admin/vouchers`. Sin él esas rutas responden 404.
- Para crear un lote respaldado por un pago CoDi real, que solo se activa cuando llega el webhook firmado de Pey:

```sh
ADMIN_TOKEN=… node scripts/mint-vouchers.mjs --origin https://vitalik-satoshi.getanepub.com \
  --count 5 --amount 10 --phone 5512345678
```

El script imprime los códigos hasta que el cobro queda `PAID`. Antes de la entrega pública, pon `INVITE_REQUIRED=0` y vuelve a desplegar.

## Credenciales de AWS

**Recomendado: OIDC, sin llaves de larga duración.**

1. En IAM, crea un proveedor de identidad OpenID Connect con URL `https://token.actions.githubusercontent.com` y audiencia `sts.amazonaws.com`.
2. Crea un rol con esta relación de confianza:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Principal": { "Federated": "arn:aws:iam::<CUENTA>:oidc-provider/token.actions.githubusercontent.com" },
    "Action": "sts:AssumeRoleWithWebIdentity",
    "Condition": {
      "StringEquals": {
        "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
        "token.actions.githubusercontent.com:sub": "repo:AlejoReyna/Reffill:environment:production"
      }
    }
  }]
}
```

3. Dale al rol esta política:

```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": [
      "lightsail:GetContainerServices",
      "lightsail:GetContainerServiceDeployments",
      "lightsail:GetContainerImages",
      "lightsail:CreateContainerServiceRegistryLogin",
      "lightsail:RegisterContainerImage",
      "lightsail:CreateContainerServiceDeployment"
    ],
    "Resource": "*"
  }]
}
```

4. Guarda el ARN del rol en la variable `AWS_DEPLOY_ROLE_ARN`.

**Alternativa rápida:** un usuario IAM con la misma política y sus llaves en los secrets `AWS_ACCESS_KEY_ID` y `AWS_SECRET_ACCESS_KEY` del environment `production`. Deja `AWS_DEPLOY_ROLE_ARN` sin definir.

## Publicar una versión de Kubo

1. Sube `version` en `apps/desktop/src-tauri/tauri.conf.json` (por ejemplo, `0.2.0`) y haz merge a `main`.
2. Crea y sube el tag: `git tag v0.2.0 && git push origin v0.2.0`.
3. Al terminar, revisa el release borrador en GitHub y publícalo.

Los instaladores de macOS no están firmados ni notarizados. Para firmarlos, agrega los secrets `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD` y `APPLE_TEAM_ID` y pásalos como `env` al paso de `tauri-action`.

## Reversión

Si un despliegue falla, Lightsail mantiene activa la versión anterior y el workflow falla en rojo. Para regresar a una imagen previa sin un nuevo commit, ejecuta `scripts/deploy-lightsail.mjs` con la referencia anterior (`:refillmx.app.<N>`), como indica el README.


### Contexto y salida de inferencia

`MAX_COMPLETION_TOKENS` fija el máximo global del gateway (16,384 por defecto). Sin un límite explícito en la petición, la API usa hasta 4,096. El catálogo publica el límite efectivo de cada modelo. Los modelos con una ventana corta dejan al menos la mitad del contexto para la entrada. El límite de salida de la promoción se configura aparte con `TRIAL_MAX_COMPLETION_TOKENS`.

Gemma puede probarse en una revisión de Cloud Run con `./infra/gcp-gpu/gpu-gcp.sh contexto mini 131072 ctx128-prueba`. La etiqueta permite llamar directamente a la revisión. Mantén el `maxContext` de Gemma en `UPSTREAM_EXTRA_MODELS` alineado con la revisión que recibe tráfico. Actualízalo a 131072 después de verificar el arranque de la GPU y pasar tráfico a la revisión validada. Si se revierte Gemma a 65,536, revierte también el catálogo. Qwen en EC2 usa un contexto independiente, publicado por `UPSTREAM_MODEL_MAX_CONTEXT`.
