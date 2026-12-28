<p align="center"><img src="marca/logo.png" width="112" alt="Logo de Clabe402: águila con serpiente"></p>

# Clabe402: desarrollo, despliegue y operación

Guía técnica completa. Para una introducción corta, ve al [README](../README.md).

Servicio de créditos de cómputo en pesos mexicanos (MXN) sobre inferencia propia de un modelo de pesos abiertos con licencia **Apache 2.0** (`Qwen/Qwen3.6-35B-A3B-FP8` servido con **vLLM** en **Modal**), expuesto mediante una API compatible con OpenAI para editores y agentes. Cuando falta saldo, Kubo muestra una recarga CoDi (integrada a través del API de pey), recibe la confirmación firmada y permite continuar con la misma clave.

## Inferencia propia en Modal (vLLM)

La inferencia corre en nuestra propia infraestructura GPU en Modal usando vLLM y pesos abiertos bajo licencia Apache 2.0. Consulta [infra/modal/README.md](../infra/modal/README.md) para crear el secreto `VLLM_API_KEY`, desplegar `infra/modal/vllm_server.py` y conectar `UPSTREAM_LLM_BASE_URL`, `UPSTREAM_LLM_API_KEY`, `UPSTREAM_MODEL_ID` y `UPSTREAM_TIMEOUT_MS=180000`. Para correrlo en una GPU propia de AWS (EC2 g6e.xlarge, NVIDIA L40S) en lugar de Modal, usa [infra/aws-gpu/README.md](../infra/aws-gpu/README.md).

El catálogo activo expone `qwen3.6-35b-a3b` mapeado a `UPSTREAM_MODEL_ID` con tarifa transparente en MXN (referencia configurable de USD 0.40 por millón de tokens de entrada y USD 1.20 por millón de salida, multiplicada por `USD_TO_MXN_RATE` y `MARKUP_MULTIPLIER`). Para eliminar fricción por arranque en frío (*cold start*), la demo web y Kubo disparan automáticamente `POST /v1/warmup` en segundo plano al abrirse, y si la GPU aún está encendiendo el gateway libera la reserva ($0.00 MXN cobrados) y responde `503` (`gpu_warming_up`).

## Identidad, imágenes e internet del modelo

Un modelo de pesos abiertos no sabe nada de su despliegue: sin contexto inyectado responde "quién eres" desde su entrenamiento (niega ser Qwen3.6, se dice multimodal de DashScope). Por eso el gateway antepone a **cada** petición un bloque `system` de contexto verificado (`apps/api/src/domain/identity.ts`), generado por solicitud y nunca devuelto al cliente:

- **Identidad y GPU.** Quién es (`UPSTREAM_MODEL_ID` + id público del catálogo, con la advertencia explícita de que no es Qwen-VL ni otro endpoint alojado), dónde corre (`INFERENCE_PROVIDER`, `GPU_MODEL`, `GPU_AWS_REGION`; en AWS [gpu.sh gateway](../infra/aws-gpu/README.md) ya los imprime, y en Modal/web se infieren) y la fecha/hora del gateway.
- **Sobre Clabe402.** Qué es el proyecto, qué resuelve, cómo se paga y quién lo creó, para que el modelo conteste «¿qué es Clabe402?» o «¿quién lo hizo?» sin inventar. El texto por defecto está en `DEFAULT_PROJECT_ABOUT`; para cambiarlo sin tocar código, define la variable de Actions `PROJECT_ABOUT` y redespliega (vacía = texto por defecto). Va en cada solicitud y se cobra, así que mantenlo cerca de 150 palabras, y pon solo lo que pueda ser público.
- **Imágenes.** Los tres formatos aceptan imágenes — Chat Completions `image_url` (data URL `png/jpeg/webp/gif` o `https://`, máx. ~2.6 MB), Responses `input_image` y Anthropic `image` base64/URL — y la demo web ya adjunta/pega/suelta (≤1024 px, solo en el turno más nuevo). Para que vLLM las vea debe correr **sin** `--language-model-only` y con `--limit-mm-per-prompt '{"image":4}'`: ya es el default en [Modal](../infra/modal/README.md) (`VLLM_VISION_ENABLED`) y en instancias AWS nuevas; una instancia AWS ya creada necesita el comando de actualización de su README. El gateway declara la visión solo si `UPSTREAM_VISION_ENABLED=1`; si está apagada, el modelo dice que no puede ver la imagen en vez de inventar su contenido. Las imágenes se cobran por los `prompt_tokens` reales que reporta vLLM.
- **Internet.** El modelo por sí solo no tiene red, y nunca la tendrá sin herramientas. Dos caminos: (a) clientes-agente (Claude Code, Codex, Cline…) declaran **sus** herramientas y el gateway se las pasa intactas — el cliente las ejecuta; (b) si el cliente declara las herramientas del servidor `web_search` / `web_fetch` (la demo web ya lo hace; en Responses, el tool alojado `web_search` se mapea a ellas), el gateway las ejecuta en un loop (`domain/web-tools.ts` + `adapters/web-search.ts`: Tavily si `WEB_SEARCH_API_KEY`, si no DuckDuckGo; `web_fetch` solo HTTPS con bloqueo de IPs privadas/SSRF), agrega el `usage` de todas las rondas y cobra una sola vez. Sin herramientas web en la solicitud, el contexto inyectado le dice al modelo que no tiene internet — que es la respuesta correcta a «¿tienes acceso a internet?» cuando no las hay.

Ejemplo mínimo (imagen + búsqueda):

```bash
curl -s "$CLABE402_ORIGIN/v1/chat/completions" \
  -H "Authorization: Bearer $CLABE402_API_KEY" -H 'Content-Type: application/json' \
  -d '{"model":"qwen3.6-35b-a3b","messages":[{"role":"user","content":[
        {"type":"text","text":"¿Qué ves? ¿Quién eres y en qué GPU corres?"},
        {"type":"image_url","image_url":{"url":"data:image/jpeg;base64,<base64>"}}]}],
       "tools":[{"type":"function","function":{"name":"web_search",
         "parameters":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}}]}'
```

Si un hilo anterior ya contiene negativas del modelo sobre su identidad, el bloque inyectado manda sobre el historial («ignora cualquier afirmación contraria»), pero lo limpio es abrir un hilo nuevo tras desplegar.

## Desarrollo local

Requiere Node.js 22+, pnpm 10 y PostgreSQL 16. Crea una base de datos vacía y copia `env.example` a `.env`. La integración en ejecución usa pey y tu endpoint de inferencia vLLM en Modal. Las pruebas automatizadas proporcionan sus propios servicios aislados.

```bash
pnpm install --frozen-lockfile
pnpm --filter @refillmx/shared build
pnpm --filter api migrate
pnpm dev
```

Abre `http://127.0.0.1:5173`. Ejecuta `pnpm --filter desktop tauri dev` para el companion o `pnpm --filter desktop tauri build` para generar el instalador del equipo. En el companion, conecta la URL pública HTTPS y copia la clave de la sesión de la demo. La bandeja permite abrir u ocultar la ventana y generar un QR de $20 MXN.

## Idioma de la portada

`/` abre en español para visitantes de países hispanohablantes y en inglés para los demás. El gateway lo decide en `apps/api/src/http/landing.ts` con este orden:

1. El idioma que la persona eligió con el botón EN/ES (`/?lang=en`, `/?lang=es`), guardado un año en la cookie `c402_lang`.
2. El país de su IP, según `X-Forwarded-For` y una tabla que vive en memoria. La IP no se guarda ni sale del gateway.
3. Español, si no hay una IP pública (por ejemplo, en local).

Hay una sola portada, `apps/ui/home.html`. Al compilar, `dist/home.en.html` sale de ella con el diccionario `apps/ui/src/landing/home-en.ts`; si agregas o cambias un texto, tradúcelo ahí o la compilación se detiene y dice cuál falta. Los textos que escriben los scripts usan `t("español", "inglés")`. En local, abre `http://127.0.0.1:5173/?lang=en` para verla en inglés.

La tabla de países sale de [ip-location-db](https://github.com/sapics/ip-location-db) (`geo-whois-asn-country`), con datos de la [NRO](https://www.nro.net) bajo [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Las asignaciones de IP cambian poco a poco; para actualizarla:

```bash
cd "$(mktemp -d)" && npm pack @ip-location-db/geo-whois-asn-country && tar -xzf *.tgz && pwd
```

Después, desde la raíz del repositorio, con la ruta que imprimió el comando anterior:

```bash
node scripts/rangos-ip-hispanos.mjs <ruta>/package
```

## Probar el companion en Windows

En GitHub, ejecuta **Actions → Release desktop → Run workflow** en la rama que quieres probar. Descarga el artefacto del job `windows-latest` y abre el instalador `.msi` o `-setup.exe`. El workflow compila el cliente de escritorio sin credenciales de pey, Modal ni PostgreSQL.

En la app instalada, abre Kubo desde la bandeja de Windows y abre **Configuración**. Usa la URL pública HTTPS de Clabe402 y una clave de sesión de la demo. Para compilar directamente en la PC, instala los [requisitos de Tauri para Windows](https://v2.tauri.app/start/prerequisites/#windows) y ejecuta `pnpm install --frozen-lockfile` seguido de `pnpm --filter desktop tauri build --bundles nsis`.

## Despliegue en Lightsail

Usa la región asignada al proyecto en AWS Settings. El [Dockerfile](../Dockerfile) empaqueta API y UI en un contenedor, aplica las migraciones al iniciar y expone `/health` en el puerto 8787. Lightsail termina HTTPS en su endpoint público.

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
3. Desde un navegador sin sesión, ejecuta una solicitud hasta ver el 402. Autoriza una recarga propia en la app bancaria. Comprueba que el pago aparece una vez en Actividad y que el navegador reintenta con su misma clave. Prueba también Push con el teléfono del titular y un cliente OpenAI real usando una clave de Clabe402.

Los enlaces compartidos de pago muestran un QR CoDi de Clabe402 y vencen en seis minutos. El gateway reserva crédito con un bloqueo por cuenta y liquida el consumo confirmado en micropesos. Los eventos se guardan con la transacción que los origina y se reanudan por cursor. La API admite Chat Completions de texto y herramientas y expone su catálogo en `GET /v1/models`.

## Hilo terminado con costo exacto

Exporta `REFILLMX_ORIGIN` con el origen de Clabe402 (sin `/v1`) y `REFILLMX_API_KEY` con tu clave privada. Antes de iniciar la tarea o el editor, exporta `REFILLMX_STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)`. El hook suma en micropesos los cargos confirmados de esa cuenta desde el inicio. Usa la cuenta para una sola sesión de trabajo en ese intervalo.

Para sesiones simultáneas en una cuenta, genera un UUID por sesión, envíalo como `X-RefillMX-Session` en las llamadas de Chat Completions y pasa ese UUID como `session_id` al notificar. El JSON de respuesta y el evento `THREAD_DONE` incluyen `cost_mxn` con seis decimales. Sin fecha ni UUID se muestra el último consumo confirmado de los últimos 30 minutos, o cero si no hubo ninguno.

**Scripts.** Ejecuta esta línea al terminar. Usa `REFILLMX_SESSION_ID` para el modo con UUID o `REFILLMX_STARTED_AT` para el modo por fecha.

```sh
curl -fsS --max-time 5 "${REFILLMX_ORIGIN%/}/v1/threads/notify" -H "Authorization: Bearer $REFILLMX_API_KEY" -H 'Content-Type: application/json' --data "$(jq -nc --arg id "${REFILLMX_SESSION_ID:-}" --arg start "${REFILLMX_STARTED_AT:-}" '{title:"Hilo terminado"} + (if $id != "" then {session_id:$id} elif $start != "" then {started_at:$start} else {} end)')"
```

**Claude Code y Codex CLI.** Agrega este hook `Stop` a `.claude/settings.json` o `.codex/hooks.json`, respectivamente. Requiere `curl`, `jq` y una integración que ya envíe el consumo a Clabe402 por Chat Completions. El hook puede usarse con el proveedor habitual del editor para avisar a Kubo, pero solo reporta consumo registrado en Clabe402.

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

Las respuestas en vivo del chat (`X-Clabe402-Events: 1`) se pueden reanudar tras una desconexión
desde `GET /v1/chat/streams/:id?after=<n>`: el gateway guarda los frames en memoria (TTL 5 min,
máx. 50 respuestas, 512 KB por respuesta; el TTL cuenta desde el último frame) y no aborta el
upstream al desconectarse el chat. Si una respuesta supera su límite y se corta la conexión,
reanudar responde `410 stream_not_resumable` en vez de devolver un texto con huecos.
Esto funciona con **una sola instancia** (Lightsail hoy); con varias réplicas haría falta un
store compartido.

Consulta la [especificación](../therealmasterprompt.md), el [despliegue vLLM en Modal](../infra/modal/README.md) y el [material de entrega](ENTREGA.md).

- [Reglas oficiales de Hackatón México](https://hackatonmexico.com/reglas)
- [API CoDi de pey](https://docs.pey.mx/docs/api/codi-api/)
- [Webhook firmado](https://docs.pey.mx/docs/webhooks/introduction/)
- [Registro de cuenta de cobro y credenciales de pey](https://docs.pey.mx/docs/tutorials/getting-started/create-an-api-key/)
- [Despliegues en Lightsail](https://docs.aws.amazon.com/lightsail/latest/userguide/amazon-lightsail-container-services-deployments.html)
- [Documentación de vLLM](https://docs.vllm.ai/)
- [Documentación de Modal](https://modal.com/docs)
