import { badge, callout, code, heading, metaStrip, table } from "../components";

const S = "infraestructura";

const diagram = `Navegador · Kubo · CLI (npx clabe402) · Codex / Claude Code / OpenCode
        │  HTTPS (www.clabe402.xyz y docs.clabe402.xyz)
        ▼
┌───────────────────────────── AWS ──────────────────────────────┐
│ Lightsail · servicio de contenedores "refillmx" (1 contenedor) │
│   gateway Node 22 :8787 + web + /chat/ + /admin/ + docs        │
│        │ TLS verify-full              │ SES v2                 │
│        ▼                              ▼                        │
│   PostgreSQL administrado        correos: códigos, OTP,        │
│   (libro mayor en MXN)           regalos y vouchers            │
└────────┬───────────────────────────────────────┬───────────────┘
         │ HTTPS + webhooks firmados             │ HTTPS + Bearer (VLLM_API_KEY)
         ▼                                       ▼
   Pey (API CoDi)          ┌────────────── Google Cloud (us-central1) ─────────────┐
                           │ Cloud Run "clabe402-mini" · vLLM · Gemma 4 26B NVFP4  │
                           │   media NVIDIA RTX PRO 6000 Blackwell (48 GB)         │
                           │   escala a cero · máx. 1 instancia · 16 concurrentes  │
                           │        ▲ pesos (Run:ai Model Streamer)                │
                           │ Cloud Storage (bucket de modelos) · Secret Manager    │
                           └───────────────────────────────────────────────────────┘`;

const deployFlow = `push a main
  └─ ci.yml          typecheck, build, migraciones y pruebas contra PostgreSQL 16, build de Docker
  └─ deploy-api.yml
       1. aws-actions/configure-aws-credentials  → OIDC (rol sin llaves de larga duración)
       2. docker build --platform linux/amd64     → imagen única (gateway + web + chat + admin + docs)
       3. aws lightsail push-container-image       → registro privado del servicio "refillmx"
       4. node scripts/deploy-lightsail.mjs        → create-container-service-deployment
       5. espera hasta ACTIVE (si falla, sigue activa la versión anterior)
       6. smoke test: GET /health`;

const cloudRunMini = `gcloud beta run deploy clabe402-mini \\
  --region us-central1 \\
  --image vllm/vllm-openai:v0.34.0 \\
  --gpu 0.5 --gpu-type nvidia-rtx-pro-6000 --no-gpu-zonal-redundancy \\
  --cpu 10 --memory 40Gi --no-cpu-throttling \\
  --min-instances 0 --max-instances 1 --concurrency 16 \\
  --timeout 3600 --port 8080 --execution-environment gen2 \\
  --set-secrets VLLM_API_KEY=<secreto>:latest \\
  --no-invoker-iam-check
# Extracto de infra/gcp-gpu/gpu-gcp.sh (desplegar mini). Los argumentos de vLLM van en la tabla de abajo.`;

export const infraPage = (): string => `
<h1>Infraestructura</h1>
<p class="lead">
  Los tokens de Clabe402 salen de una <strong>GPU NVIDIA RTX PRO 6000 Blackwell en Google Cloud Run</strong>,
  donde vLLM sirve Gemma 4 26B. <strong>AWS</strong> hospeda el resto: el gateway, la base de datos y el correo. Esta página describe solo lo que está en el
  repositorio (código, workflows y scripts de <code>infra/</code>); los valores de producción viven en variables y secretos de GitHub.
</p>
${metaStrip(["GPU: NVIDIA RTX PRO 6000 en Google Cloud Run", "Modelo: Gemma 4 26B (vLLM)", "Gateway: AWS Lightsail", "Pagos: Pey (CoDi)"])}

${heading(S, "mapa", "Mapa general")}
${code("Cómo viaja una solicitud", diagram, { highlight: false })}
<p>
  Todo lo que ve el usuario sale de <strong>un solo contenedor</strong>. El gateway valida la llave, reserva saldo en el
  libro mayor, aparta un lugar en la GPU y reenvía la petición a vLLM en Cloud Run. Al terminar liquida el costo real en MXN.
  Si no hay saldo responde <code>402</code> y crea el cobro CoDi con Pey.
</p>

${heading(S, "gpu", "La GPU: NVIDIA RTX PRO 6000 Blackwell")}
<p>
  Cloud Run ofrece la <strong>NVIDIA RTX PRO 6000 Blackwell Server Edition</strong> con el tipo <code>nvidia-rtx-pro-6000</code>.
  Estas son las especificaciones oficiales de la tarjeta completa:
</p>
${table(
  ["Especificación", "Valor"],
  [
    ["Arquitectura", "NVIDIA Blackwell"],
    ["Memoria", "96 GB GDDR7 con ECC, interfaz de 512 bits"],
    ["Ancho de banda de memoria", "1,597 GB/s"],
    ["Núcleos CUDA", "24,064"],
    ["Tensor Cores (5.ª gen.)", "FP4: 4 PFLOPS · FP8: 2 PFLOPS · BF16: 1 PFLOP · TF32: 234 TFLOPS"],
    ["RT Cores (4.ª gen.)", "188"],
    ["FP32", "120 TFLOPS"],
    ["Consumo máximo", "Hasta 600 W (configurable)"],
    ["Interfaz", "PCIe Gen 5"],
    ["MIG", "Hasta 4 instancias aisladas"],
    ["Video", "NVENC de 9.ª gen. y NVDEC de 6.ª gen."],
  ]
)}
<p>Lo que Clabe402 usa de ella en Cloud Run:</p>
${table(
  ["Punto", "Configuración en Clabe402", "Por qué"],
  [
    ["Fracción de GPU", "<strong>Media tarjeta</strong> (<code>--gpu 0.5</code>): 48 GB de VRAM", "Gemma 4 26B en 4 bits cabe con holgura y cuesta la mitad. La GPU fraccionada está en vista previa (Preview) en Cloud Run y se despliega con <code>gcloud beta</code>. Con <code>MINI_GPU=1</code> el script usa la tarjeta completa (96 GB)."],
    ["CPU y RAM de la instancia", "10 vCPU y 40 GiB (con GPU completa: 20 vCPU y 80 GiB)", "Son los mínimos que pide Cloud Run para cada tamaño de GPU."],
    ["Formato de los pesos", "<code>nvidia/Gemma-4-26B-A4B-NVFP4</code>", "NVFP4 es el formato de 4 bits de NVIDIA que aprovechan los Tensor Cores FP4 de Blackwell. Gemma 4 26B es un modelo de mezcla de expertos con ~4B de parámetros activos por token (A4B)."],
    ["Caché KV", "<code>--kv-cache-dtype=fp8</code>, <code>--gpu-memory-utilization=0.92</code>", "vLLM aparta el 92 % de la VRAM; la caché en FP8 deja más contexto por petición."],
    ["Contexto y concurrencia", "<code>--max-model-len=65536</code>, <code>--max-num-seqs=16</code>", "Hasta 16 respuestas se generan a la vez; la 17.ª espera turno."],
    ["Visión y herramientas", "<code>--limit-mm-per-prompt={\"image\":4}</code>, parsers <code>gemma4</code> de herramientas y razonamiento", "Acepta hasta 4 imágenes por petición y llamadas a funciones para agentes."],
    ["Redundancia zonal", "Apagada (<code>--no-gpu-zonal-redundancy</code>)", "Baja el costo por segundo; a cambio, la conmutación entre zonas es de mejor esfuerzo."],
  ]
)}
${callout(
  "<strong>Tope de personas:</strong> como la GPU atiende 16 respuestas a la vez, el gateway limita a 5 las cuentas activas (3 públicas, 1 del jurado y 1 del dueño). Quien no alcanza lugar recibe <code>429 gpu_full</code> con <code>Retry-After</code> y no se le cobra.",
  "info"
)}

${heading(S, "google-cloud", "Google Cloud: dónde corre la GPU")}
${table(
  ["Servicio", "Recurso", "Para qué"],
  [
    ["<strong>Cloud Run (servicio con GPU)</strong>", "<code>clabe402-mini</code> en <code>us-central1</code>", "Corre la imagen oficial <code>vllm/vllm-openai:v0.34.0</code> con Gemma 4 26B y expone una API compatible con OpenAI en <code>/v1</code>. Escala a cero (<code>min-instances 0</code>) y tiene a lo más una instancia (<code>max-instances 1</code>)."],
    ["<strong>Cloud Run (segundo servicio)</strong>", "<code>clabe402-pro</code>", "El mismo script permite desplegar Nemotron 3.5 Super 120B (NVFP4) en una RTX PRO 6000 completa (96 GB, 20 vCPU, 80 GiB)."],
    ["<strong>Cloud Storage</strong>", "Bucket <code>clabe402-modelos-&lt;proyecto&gt;</code> con acceso uniforme", "Guarda los pesos copiados de Hugging Face. vLLM los lee con Run:ai Model Streamer (<code>--load-format=runai_streamer</code>, 16 lecturas en paralelo) directo a la GPU, sin disco local."],
    ["<strong>Secret Manager</strong>", "Secreto con la llave de vLLM", "Cloud Run la inyecta como <code>VLLM_API_KEY</code>. Sin esa llave vLLM rechaza cualquier petición."],
    ["<strong>IAM</strong>", "Cuenta de servicio <code>clabe402-vllm</code>", "Solo puede leer y escribir el bucket de modelos y leer la llave en Secret Manager."],
    ["<strong>Cloud Logging y Cloud Monitoring</strong>", "Registros de la revisión y métricas", "Diagnóstico (por ejemplo, la concurrencia real que imprime vLLM al arrancar). El bot <strong>Clabe402 Sentinel</strong> vigila el servicio en solo lectura (<code>roles/run.viewer</code> y <code>roles/monitoring.viewer</code>) y avisa por Telegram."],
  ]
)}
${code("Despliegue de la GPU (resumen)", cloudRunMini, { highlight: false })}

<h3>Cómo llega el gateway a la GPU</h3>
<ol>
  <li>La URL de Cloud Run, la llave, el modelo, la GPU, la región, el contexto y las tarifas en USD de cada modelo van en el secreto <code>UPSTREAM_EXTRA_MODELS</code> (JSON). El script lo genera con <code>gpu-gcp.sh json</code>.</li>
  <li>El gateway crea un cliente por modelo y enruta cada petición según el <code>model</code> pedido. Nunca cambia en silencio a otro modelo.</li>
  <li>Si la GPU está en cero, la primera petición (o <code>POST /v1/warmup</code>, que dispara el chat al abrirse) la despierta. Cloud Run asigna la GPU en segundos, pero cargar los pesos toma varios minutos. Por eso las peticiones a estos modelos esperan hasta <code>UPSTREAM_EXTRA_TIMEOUT_MS</code> (600 s por defecto).</li>
  <li>Sin tráfico, Cloud Run baja la instancia a cero y deja de cobrar la GPU. No hay instancias mínimas encendidas.</li>
</ol>
${callout(
  "<strong>Acceso a la URL de Cloud Run:</strong> el servicio se despliega sin la verificación IAM de invocador (<code>--no-invoker-iam-check</code>), así que la URL es alcanzable desde internet. La protección es la llave de vLLM: sin el <code>Bearer</code> correcto, vLLM responde 401.",
  "warn"
)}

${heading(S, "aws", "AWS: qué servicios se usan y para qué")}
${table(
  ["Servicio", "Recurso", "Para qué lo usa Clabe402", "Estado"],
  [
    [
      "<strong>Amazon Lightsail · Container Service</strong>",
      "Servicio <code>refillmx</code>, contenedor <code>web</code>, puerto <code>8787</code>",
      "Corre la imagen del <code>Dockerfile</code>: gateway (API), web, <code>/chat/</code>, <code>/admin/</code> y este sitio de documentación (se sirve cuando el host es <code>docs.clabe402.xyz</code>). Lightsail termina HTTPS y revisa <code>/health</code> cada 15 s. Al arrancar, el contenedor aplica las migraciones y luego inicia el gateway.",
      badge("En producción", "ok"),
    ],
    [
      "<strong>Lightsail · registro de imágenes</strong>",
      "Imágenes <code>:refillmx.app.N</code>",
      "Cada despliegue sube una imagen versionada. Para revertir se despliega la referencia anterior sin un commit nuevo.",
      badge("En producción", "ok"),
    ],
    [
      "<strong>Lightsail · base de datos administrada</strong>",
      "PostgreSQL (secreto <code>DATABASE_URL</code>; CI prueba contra la versión 16)",
      "Cuentas, llaves (solo su hash SHA-256), libro mayor inmutable en MXN, cobros CoDi, vouchers, hilos y bitácora de eventos de Pey. La conexión exige <code>sslmode=verify-full</code> con el paquete de certificados de Amazon RDS que se incluye en la imagen.",
      badge("En producción", "ok"),
    ],
    [
      "<strong>Amazon SES v2</strong>",
      "Remitente verificado; región <code>us-east-2</code> por defecto en el código",
      "Envía el código de entrada con correo, el OTP del panel de administración y los correos de regalos y vouchers (<code>SendEmail</code> directo desde el gateway).",
      badge("En producción", "ok"),
    ],
    [
      "<strong>AWS IAM</strong>",
      "Proveedor OIDC de GitHub + rol de despliegue; usuario de servicio con llaves en secretos",
      "El workflow asume un rol por OIDC limitado a las acciones de Lightsail que necesita el despliegue (sin llaves de larga duración). El gateway usa un usuario IAM aparte, cuyas llaves viven como secreto, para SES y para la GPU de EC2.",
      badge("En producción", "ok"),
    ],
    [
      "<strong>AWS Lambda</strong>",
      "Función <code>refillmx-send-gift-email</code> (Node 22, arm64, 256 MB)",
      "Ruta alterna para el correo de regalos. El gateway solo la usa si se configura <code>GIFT_EMAIL_LAMBDA_NAME</code>; el workflow de producción no la pasa, así que hoy el correo sale directo por SES.",
      badge("Alterna", "warn"),
    ],
    [
      "<strong>Amazon EC2 + SSM Parameter Store</strong>",
      "<code>g6e.xlarge</code> (1× NVIDIA L40S 48 GB) en <code>us-east-2</code>, IP elástica, disco gp3",
      "Primera GPU propia (Qwen3.6 35B). El código la conserva: con <code>GPU_INSTANCE_ID</code> el gateway la prende con <code>StartInstances</code> y la instancia se apaga sola por inactividad. La llave y la config de vLLM viven en SSM. Opcional: pesos en S3.",
      badge("Anterior", "warn"),
    ],
    [
      "<strong>Amazon Bedrock</strong>",
      "Variables <code>UPSTREAM_SECONDARY_*</code>",
      "El gateway admite un segundo modelo en un servicio administrado. Ya no se usa para Clabe402 porque no lo cubren los créditos de AWS.",
      badge("Sin uso", "no"),
    ],
  ]
)}

${heading(S, "despliegue", "Despliegue continuo en AWS")}
${code("GitHub Actions → Lightsail", deployFlow, { highlight: false })}
<ul>
  <li>Nunca corren dos despliegues a la vez (<code>concurrency: deploy-production</code>) y uno en curso no se cancela.</li>
  <li>Los secretos viven en el environment <code>production</code> de GitHub. <code>deploy-lightsail.mjs</code> los manda a Lightsail en un archivo temporal con permisos <code>0600</code> que borra al terminar, y los quita del entorno de cada llamada a <code>aws</code>.</li>
  <li>El build puede correr en un runner propio de macOS (variable <code>CI_RUNNER</code>); por defecto usa <code>ubuntu-latest</code>.</li>
</ul>

${heading(S, "seguridad", "Secretos y buenas prácticas")}
<ul>
  <li>Ninguna llave vive en la imagen ni en el repositorio: GitHub guarda las del gateway, Secret Manager la de vLLM, y SSM la de la GPU de EC2.</li>
  <li>Las llaves de los usuarios se guardan solo como hash SHA-256.</li>
  <li>El webhook de Pey se acepta solo con firma válida.</li>
  <li>La base exige TLS con verificación de certificado (<code>verify-full</code>).</li>
</ul>

${heading(S, "fuentes", "Fuentes")}
<ul>
  <li><a href="https://www.nvidia.com/en-us/data-center/rtx-pro-6000-blackwell-server-edition/" target="_blank" rel="noopener noreferrer">NVIDIA RTX PRO 6000 Blackwell Server Edition</a> (especificaciones de la tarjeta).</li>
  <li><a href="https://docs.cloud.google.com/run/docs/configuring/services/gpu" target="_blank" rel="noopener noreferrer">Google Cloud: GPU en servicios de Cloud Run</a> (tipo <code>nvidia-rtx-pro-6000</code>, GPU fraccionada, mínimos de CPU y memoria, redundancia zonal).</li>
  <li>En el repositorio: <code>Dockerfile</code>, <code>.github/workflows/deploy-api.yml</code>, <code>scripts/deploy-lightsail.mjs</code>, <code>infra/gcp-gpu/gpu-gcp.sh</code>, <code>infra/aws-gpu/</code>, <code>infra/lambda/send-gift-email/</code> y <code>docs/tope-usuarios-gpu.md</code>.</li>
</ul>`;
