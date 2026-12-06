# RefillMX

Servicio de créditos de cómputo en pesos mexicanos (MXN) sobre inferencia propia de un modelo de pesos abiertos con licencia **Apache 2.0** (`Qwen/Qwen3.6-35B-A3B-FP8` servido con **vLLM** en **Modal**), expuesto mediante una API compatible con OpenAI para editores y agentes. Cuando falta saldo, Kubo muestra una recarga CoDi (integrada a través del API de pey), recibe la confirmación firmada y permite continuar con la misma clave.

## Inferencia propia en Modal (vLLM)

La inferencia corre en nuestra propia infraestructura GPU en Modal usando vLLM y pesos abiertos bajo licencia Apache 2.0. Consulta [infra/modal/README.md](infra/modal/README.md) para crear el secreto `VLLM_API_KEY`, desplegar `infra/modal/vllm_server.py` y conectar `UPSTREAM_LLM_BASE_URL`, `UPSTREAM_LLM_API_KEY`, `UPSTREAM_MODEL_ID` y `UPSTREAM_TIMEOUT_MS=180000`.

El catálogo activo expone `qwen3.6-35b-a3b` mapeado a `UPSTREAM_MODEL_ID` con tarifa transparente en MXN (referencia configurable de USD 0.40 por millón de tokens de entrada y USD 1.20 por millón de salida, multiplicada por `USD_TO_MXN_RATE` y `MARKUP_MULTIPLIER`). Para eliminar fricción por arranque en frío (*cold start*), la demo web y Kubo disparan automáticamente `POST /v1/warmup` en segundo plano al abrirse, y si la GPU aún está encendiendo el gateway libera la reserva ($0.00 MXN cobrados) y responde `503` (`gpu_warming_up`).

## Desarrollo local

Requiere Node.js 22+, pnpm 10 y PostgreSQL 16. Crea una base de datos vacía y copia `env.example` a `.env`. La integración en ejecución usa pey y tu endpoint de inferencia vLLM en Modal. Las pruebas automatizadas proporcionan sus propios servicios aislados.

```bash
pnpm install --frozen-lockfile
pnpm --filter @refillmx/shared build
pnpm --filter api migrate
pnpm dev
```

Abre `http://127.0.0.1:5173`. Ejecuta `pnpm --filter desktop tauri dev` para el companion o `pnpm --filter desktop tauri build` para generar el instalador del equipo. En el companion, conecta la URL pública HTTPS y copia la clave de la sesión de la demo. La bandeja permite abrir u ocultar la ventana y generar un QR de $20 MXN.

## Probar el companion en Windows

En GitHub, ejecuta **Actions → Release desktop → Run workflow** en la rama que quieres probar. Descarga el artefacto del job `windows-latest` y abre el instalador `.msi` o `-setup.exe`. El workflow compila el cliente de escritorio sin credenciales de pey, Modal ni PostgreSQL.

En la app instalada, abre Kubo desde la bandeja de Windows y abre **Configuración**. Usa la URL pública HTTPS de RefillMX y una clave de sesión de la demo. Para compilar directamente en la PC, instala los [requisitos de Tauri para Windows](https://v2.tauri.app/start/prerequisites/#windows) y ejecuta `pnpm install --frozen-lockfile` seguido de `pnpm --filter desktop tauri build --bundles nsis`.

## Despliegue en Lightsail

Usa la región asignada al proyecto en AWS Settings. El [Dockerfile](Dockerfile) empaqueta API y UI en un contenedor, aplica las migraciones al iniciar y expone `/health` en el puerto 8787. Lightsail termina HTTPS en su endpoint público.

```bash
aws sts get-caller-identity
command -v lightsailctl
aws lightsail create-container-service --service-name refillmx --power nano --scale 1 --region "$REGION"
docker build --platform linux/amd64 -t refillmx:lightsail .
node scripts/push-lightsail.mjs "$REGION" refillmx:lightsail
node --env-file=.env.production scripts/deploy-lightsail.mjs "$REGION" "$IMAGE_REF"
```

Espera a que el servicio esté `READY` antes de subir la imagen. El script de subida pasa al plugin la sesión temporal de AWS y el socket del contexto de Docker activo. Usa la referencia versionada del registro de Lightsail como `IMAGE_REF`. En el archivo ignorado `.env.production`, configura `DATABASE_URL` para un PostgreSQL 16 accesible desde el contenedor, `PEY_API_KEY`, `PEY_WEBHOOK_SECRET`, `UPSTREAM_LLM_BASE_URL`, `UPSTREAM_LLM_API_KEY`, `UPSTREAM_MODEL_ID` y `UPSTREAM_TIMEOUT_MS=180000`. Para la base privada de Lightsail, usa los parámetros `sslmode=verify-full&sslrootcert=/app/ca/aws-rds-global.pem` en la URL. Restringe el acceso a la configuración del despliegue en Lightsail, que almacena estas variables. El script de despliegue obtiene `PUBLIC_ORIGIN` directamente de AWS y sondea `GET ${UPSTREAM_LLM_BASE_URL}/models` antes de publicar.

Para probar con una cuenta receptora autorizada, configura `PEY_BANK_ACCOUNT_ID` con el ULID devuelto por pey para esa cuenta `ACTIVE`. Usa una llave dedicada que tenga acceso a la cuenta y configura su webhook para el entorno de prueba. El ID se aplica a todos los cobros de ese entorno. Déjalo sin definir para usar la cuenta CoDi vinculada a la llave.

1. Verifica que el despliegue esté `ACTIVE` y que `GET /health` responda 200. Abre la demo pública y verifica que Actividad establezca el flujo SSE y reciba su heartbeat a través del endpoint de Lightsail.
2. En Desarrollador de pey, actualiza el webhook de la clave de **este proyecto** a `<origen de Lightsail>/webhooks/pey`. Verifica los pagos de QR y notificación push en los registros de pey.
3. Desde un navegador sin sesión, ejecuta una solicitud hasta ver el 402. Autoriza una recarga propia en la app bancaria. Comprueba que el pago aparece una vez en Actividad y que el navegador reintenta con su misma clave. Prueba también Push con el teléfono del titular y un cliente OpenAI real usando una clave de RefillMX.

Los enlaces compartidos de pago muestran un QR CoDi de RefillMX y vencen en seis minutos. El gateway reserva crédito con un bloqueo por cuenta y liquida el consumo confirmado en micropesos. Los eventos se guardan con la transacción que los origina y se reanudan por cursor. La API admite Chat Completions de texto y herramientas y expone su catálogo en `GET /v1/models`.

## Modo demo: cobro real de $0.01

`DEMO_CENT_MODE=1` activa un modo de demostración explícito. Existe porque la CLABE del equipo seguía en validación con pey y no había garantía de resolverla antes del cierre del hackatón. Soporte de pey indicó por chat el 6 de diciembre de 2026: «Puedes poner una flag en tu código para que solo hagas cobros de 0.01 pesos y todo tu demás proceso hacerlo con los números que quieres mostrar. Nosotros veremos en el código esa flag para saber que fue por esta situación.»

Con el modo activo:

- Cada cobro CoDi que se crea en pey (QR, Push o enlace; recarga propia, 402 automático o compra de créditos para otra cuenta) es de **$0.01 MXN reales**.
- El paquete elegido sigue siendo el nominal ($10, $20 o $50) y es el que se muestra y el que el ledger acredita al llegar el webhook firmado de pey. Así el 402, el saldo, la autonomía estimada, la inferencia y los regalos se demuestran con cifras reales de producto.
- La acreditación sigue siendo única por webhook: firma Standard Webhooks, idempotencia por `transactionId` y el monto pagado debe ser exactamente $0.01. Un cobro simbólico acredita su paquete una sola vez aunque el mismo QR se pague de nuevo.
- Para auditoría, `codi_charges` guarda `amount_micros` (nominal acreditado), `charged_micros` (cobrado por CoDi) y `demo_cent = true`, y el asiento `TOPUP_CODI` guarda `demo_cent`, `nominal_mxn` y `paid_mxn` en `metadata_json`. Fuera del modo demo una restricción de base de datos obliga a que ambos montos sean iguales.
- La UI muestra el aviso «Modo demo: cobro real de $0.01» y, junto a cada QR, el monto real cobrado y el monto acreditado.

Con `DEMO_CENT_MODE=0` (predeterminado) los cobros vuelven a ser por el monto completo sin cambiar nada más. La lógica está en [`apps/api/src/domain/demo-cent.ts`](apps/api/src/domain/demo-cent.ts). En despliegue, define la variable `DEMO_CENT_MODE` del environment `production` de GitHub o en `.env.production`. `ALLOW_TEST_CENT` es independiente y solo agrega el botón de $0.01 como paquete; con el modo demo activo ese botón no aparece.

## Hilo terminado con costo exacto

Exporta `REFILLMX_ORIGIN` con el origen de RefillMX (sin `/v1`) y `REFILLMX_API_KEY` con tu clave privada. Antes de iniciar la tarea o el editor, exporta `REFILLMX_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)`. El hook suma en micropesos los cargos confirmados de esa cuenta desde el inicio. Usa la cuenta para una sola sesión de trabajo en ese intervalo.

Para sesiones simultáneas en una cuenta, genera un UUID por sesión, envíalo como `X-RefillMX-Session` en las llamadas de Chat Completions y pasa ese UUID como `session_id` al notificar. El JSON de respuesta y el evento `THREAD_DONE` incluyen `cost_mxn` con seis decimales. Sin fecha ni UUID se muestra el último consumo confirmado de los últimos 30 minutos, o cero si no hubo ninguno.

**Scripts.** Ejecuta esta línea al terminar. Usa `REFILLMX_SESSION_ID` para el modo con UUID o `REFILLMX_STARTED_AT` para el modo por fecha.

```sh
curl -fsS --max-time 5 "${REFILLMX_ORIGIN%/}/v1/threads/notify" -H "Authorization: Bearer $REFILLMX_API_KEY" -H 'Content-Type: application/json' --data "$(jq -nc --arg id "${REFILLMX_SESSION_ID:-}" --arg start "${REFILLMX_STARTED_AT:-}" '{title:"Hilo terminado"} + (if $id != "" then {session_id:$id} elif $start != "" then {started_at:$start} else {} end)')"
```

**Claude Code y Codex CLI.** Agrega este hook `Stop` a `.claude/settings.json` o `.codex/hooks.json`, respectivamente. Requiere `curl`, `jq` y una integración que ya envíe el consumo a RefillMX por Chat Completions. El hook puede usarse con el proveedor habitual del editor para avisar a Kubo, pero solo reporta consumo registrado en RefillMX.

```json
{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"curl -fsS --max-time 5 \"${REFILLMX_ORIGIN%/}/v1/threads/notify\" -H \"Authorization: Bearer $REFILLMX_API_KEY\" -H 'Content-Type: application/json' --data \"$(jq -nc --arg id \"${REFILLMX_SESSION_ID:-}\" --arg start \"${REFILLMX_STARTED_AT:-}\" '{title:\"Hilo terminado\"} + (if $id != \"\" then {session_id:$id} elif $start != \"\" then {started_at:$start} else {} end)')\" > /dev/null"}]}]}}
```

Consulta la configuración de hooks de [Claude Code](https://code.claude.com/docs/en/hooks) y [Codex CLI](https://developers.openai.com/codex/hooks).

## Validación local

```bash
pnpm -r typecheck
pnpm -r build
DATABASE_URL="$TEST_DATABASE_URL" pnpm --filter api migrate
pnpm --filter api test
cargo check --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Exporta `TEST_DATABASE_URL` con una base PostgreSQL aislada. Para ejecutar la prueba de navegador, exporta también `TEST_BROWSER` con la ruta del ejecutable de Chrome o Chromium. Con `TEST_SCREENSHOT` puedes guardar una captura de la prueba web. Las pruebas realizan cobros únicamente contra el servicio aislado de pruebas.

Consulta la [especificación](therealmasterprompt.md), el [despliegue vLLM en Modal](infra/modal/README.md) y el [material de entrega](docs/ENTREGA.md).

- [Reglas oficiales de Hackatón México](https://hackatonmexico.com/reglas)
- [API CoDi de pey](https://docs.pey.mx/docs/api/codi-api/)
- [Webhook firmado](https://docs.pey.mx/docs/webhooks/introduction/)
- [Registro de cuenta de cobro y credenciales de pey](https://docs.pey.mx/docs/tutorials/getting-started/create-an-api-key/)
- [Despliegues en Lightsail](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-container-services-deployments.html)
- [Documentación de vLLM](https://docs.vllm.ai/)
- [Documentación de Modal](https://modal.com/docs)
