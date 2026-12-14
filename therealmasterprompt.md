# AGENTS.md — Especificación Maestra, Arquitectura y Matriz de Validación

> **Proyecto:** Clabe402 *(antes RefillMX; no usar "CoDi" ni "Pey" como parte de la marca)*
> **Evento:** Hackatón México 2026 (Pey · AI Builders México · SpaceXAI · SEDECO CDMX)
> **Fechas límite (Hora Oficial CDMX, UTC-6), verificadas en hackatonmexico.com/reglas el 11 dic 2026:**
>
> * **Cierre de Postulación y de Entregas (misma fecha y hora):** 15 de diciembre de 2026, 23:59. Un proyecto no postulado al cierre no puede entregarse.
>
> * **Anuncio de Resultados:** 19 de diciembre de 2026
>
> * **Disponibilidad:** la Demo Pública, el video y el repositorio deben seguir accesibles al menos hasta el 19 de diciembre (se recomienda hasta el 31 de enero de 2027). Entre el cierre y los resultados no se despliegan cambios sustanciales a la demo.

## 1. Visión del Producto y Modelo de Negocio

Construimos un **API Gateway compatible con OpenAI en pesos mexicanos (MXN)** que sirve **modelos de pesos abiertos hospedados en GPUs propias** (AWS EC2 y Google Cloud Run), acoplado a un **Companion multiplataforma de escritorio (Linux, Windows y macOS)** y una **Demo Pública Web** que comparten el mismo frontend.

### Problema real que resolvemos

En México, estudiantes, freelancers y desarrolladores enfrentan dos fricciones al usar APIs de IA en sus editores y agentes (Cursor, Cline, Continue, Codex CLI, n8n, scripts):

1. Los chats web son gratuitos, pero las **APIs** exigen tarjeta internacional, cobros en USD y comisiones de recarga (p. ej. 5.5% en agregadores o comisiones fijas de tarjeta que vuelven inviables los micropagos de \$10–$20 MXN).

2. Cuando se agota el saldo a mitad de un hilo de programación, el desarrollador pierde el flujo (*context switching*) al tener que abrir el navegador, iniciar sesión y meter tarjeta.

### Cómo funciona de punta a punta

1. **Inferencia propia:** El titular del proyecto hospeda los modelos en sus propias GPUs (AWS EC2 g6e con L40S; Google Cloud Run con GPU) y vende **su propio servicio de inferencia**. No se revenden tokens ni accesos de APIs de terceros (lo prohíben sus términos). Cada modelo se usa conforme a su licencia (p. ej. Qwen3.6 bajo Apache 2.0; Gemma y Nemotron bajo sus términos comerciales).

2. **Recarga directa en MXN con CoDi (0% comisión):** El usuario recarga montos pequeños (\$10, $20 o $50 MXN) vía **CoDi (QR, Notificación Push o Enlace)** usando el API de **Pey**. El dinero entra al instante a la CLABE del titular del proyecto.

3. **Consumo transparente vía Proxy:** El dev configura una sola vez `OPENAI_BASE_URL` y su `OPENAI_API_KEY` fija de nuestra plataforma. Cada petición pasa por nuestro proxy, que valida saldo, enruta al modelo elegido, lee `usage.prompt_tokens` y `usage.completion_tokens` y descuenta el costo exacto en MXN (costo USD × tipo de cambio × margen operativo, p. ej. 1.20).

4. **Monitoreo y Auto-Refill en tiempo real:** El companion de escritorio (y la demo web) mantiene un canal **SSE** abierto con el backend. Cuando un hilo termina, avisa al usuario; cuando el saldo cae debajo del umbral (ej. `< $2.00 MXN`) o una llamada retorna `HTTP 402 Payment Required`, el companion cambia a estado de alerta y despliega ahí mismo el **QR CoDi** o dispara una **Notificación Push** al celular del dev. Al llegar el webhook firmado de Pey, el saldo se acredita en segundos y la petición puede reanudarse de inmediato con la misma `api_key`.

### Tarifas de referencia del catálogo inicial

Tipo de cambio configurable por variable de entorno (`USD_TO_MXN_RATE`, default `19.77`) y margen operativo configurable (`MARKUP_MULTIPLIER`, default `1.20`):

| Modelo (`model_id`) | Costo base entrada (USD / 1M) | Costo base salida (USD / 1M) | Rol en catálogo |
| ----- | ----- | ----- | ----- |
| Qwen3.6 35B A3B (GPU propia en AWS) | \$0.40 | \$1.20 | Modelo predeterminado (`UPSTREAM_MODEL_INPUT_USD` / `UPSTREAM_MODEL_OUTPUT_USD`) |
| Modelos extra en Cloud Run (`UPSTREAM_EXTRA_MODELS`) | según configuración | según configuración | Mini (Gemma) y Pro (Nemotron) |

> Estas tarifas por token aplican a la API. Una GPU propia cuesta por hora encendida, no por token, así que con poca concurrencia cobrar por token no cubre su costo: ver la sección 9 (presupuesto) y la 8.6 (Pase de GPU).

## 2. Reglas del Hackatón y Criterios de Evaluación (Cumplimiento Estricto)

Todo código, texto, diseño y flujo debe respetar las reglas oficiales (`https://hackatonmexico.com/reglas`):

### Cumplimiento legal y técnico obligatorio

* **Ambiente productivo obligatorio:** La entrega final debe operar con credenciales productivas reales de Pey (generando cobros CoDi reales y reaccionando al webhook real). Los modos simulados solo se permiten en tests locales o CI, nunca como sustituto del flujo productivo en la entrega.

* **No intermediación de terceros (Sección 7):** Nosotros somos el comercio final que vende créditos de *nuestro propio* API Gateway; los cobros llegan únicamente a la CLABE del titular de las credenciales de Pey. Está **prohibido** agregar, concentrar o dispersar pagos de otros negocios, o revender acceso crudo al API de Pey.

* **Propiedad intelectual (Sección 9):** El companion debe ser **100% original** (SVG/arte propio minimalista). Queda estrictamente prohibido usar personajes con derechos de autor. Si se reutiliza código previo al 14 de noviembre de 2026, debe declararse explícitamente en la sección de componentes previos.

* **Marcas (Sección 6):** El nombre del producto no debe contener "Pey" ni "CoDi" de forma que sugiera afiliación oficial. Solo se describe como *"integrado con CoDi a través del API de Pey"*.

* **Entregables obligatorios (Sección 10):** Demo Pública accesible sin invitación (URL web funcional; si requiere acceso, las instrucciones incluyen credenciales o un código de prueba que funcione, p. ej. el voucher del jurado, porque producción corre con `INVITE_REQUIRED=1`), video de máximo 3 minutos mostrando el cobro CoDi completo de principio a fin y la reacción del sistema, instrucciones de prueba (≤ 1,000 palabras), descripción (≤ 500 palabras) que diga explícitamente cómo usa el API de Pey, declaración de componentes previos y de terceros (Sección 9) y lista final de integrantes. Una entrega cuya demo o video no funcione al cierre se considera no entregada.

* **Encaje con las ideas oficiales:** La página de ideas del hackatón propone "Servicios que se activan solos: el pago enciende una máquina, un acceso o un tiempo de uso" (ideas 08 *Tiempo de uso* y 10 *Acceso por sesión*). Nuestro flujo "pagas con CoDi y se enciende tu GPU" es exactamente ese caso y debe ser el centro de la demo y del video.

### Pesos del jurado (priorizar ingeniería según impacto en puntaje)

| Criterio | Peso | Qué debemos garantizar técnicamente |
| ----- | ----- | ----- |
| **Uso de CoDi y API de Pey** | 30% | Soportar **QR + Notificación Push** (y enlace opcional), firma HMAC verificada en webhooks, idempotencia real y cobro productivo de 0% comisión. |
| **Impacto y relevancia** | 25% | Resolver acceso a APIs de IA en MXN sin tarjeta internacional y demo web usable por cualquier juez en 1 clic. |
| **Ejecución técnica** | 15% | Contabilidad exacta (ledger append-only), streaming con `include_usage`, seguridad de secretos y cero race conditions en saldo. |
| **Experiencia y diseño** | 15% | Companion fluido, limpio y expresivo en escritorio (Tauri v2) y web; cero fricción al pagar y retomar trabajo. |
| **Originalidad** | 15% | Flujo `HTTP 402` → alerta del companion → push/QR CoDi → acreditación en tiempo real y reanudación del hilo. |

## 3. Stack Tecnológico y Estructura del Monorepo

Se adopta un monorepo en **TypeScript + Tauri v2** para maximizar velocidad de iteración/deploy en el backend y compartir tipos y frontend entre la **Demo Pública Web** y la **App Nativa de Escritorio (Linux, Windows, macOS)**.

### Versiones fijadas (NO mezclar con versiones anteriores)

* **Runtime Backend:** Node.js `>= 22` (o Bun `>= 1.1`) + TypeScript `5.x` (`strict: true`)

* **Framework HTTP:** Hono `4.x`

* **Base de datos:** PostgreSQL 16 (Neon / Supabase) con Drizzle ORM `0.36+`

* **Frontend compartido (Web + Tauri):** Vite `6.x`, TypeScript `5.x`, Tailwind CSS `3.4.x` (o `4.x` consistente), Lucide Icons

* **Desktop Wrapper:** **Tauri v2 (`@tauri-apps/api` `^2`, `tauri` `^2`)** — usar exclusivamente el sistema de permisos `capabilities` de Tauri v2

* **CI/CD Multiplataforma:** GitHub Actions con `tauri-apps/tauri-action` para compilar artefactos de Linux (`.AppImage`/`.deb`), Windows (`.msi`/`.exe`) y macOS (`.dmg`)

### Estructura del repositorio

```
/
├── AGENTS.md
├── package.json                  # Workspaces (pnpm o npm)
├── packages/
│   └── shared/                   # Tipos Zod/TS compartidos: modelos, eventos SSE, DTOs
├── apps/
│   ├── api/                      # Backend Hono (Arquitectura Hexagonal)
│   │   ├── src/
│   │   │   ├── domain/           # Entidades, Ledger, Pricing, Máquina de estados
│   │   │   ├── application/      # Casos de uso (ProxyChat, CreateCharge, ProcessWebhook)
│   │   │   ├── ports/            # Interfaces (LlmProviderPort, PeyPaymentPort, LedgerRepo)
│   │   │   ├── adapters/         # Implementaciones (vLLM en GPU propia, PeyHttp, Postgres, SSE)
│   │   │   └── http/             # Rutas Hono (/v1/chat/completions, /v1/events, /webhooks/pey)
│   │   └── tests/                # Pruebas unitarias e integración
│   ├── ui/                       # Frontend único (Demo Web + UI embebida en Tauri)
│   │   └── src/
│   └── desktop/                  # Cascarón Tauri v2 (Rust mínimo: ventana flotante + tray)
│       └── src-tauri/
│           ├── Cargo.toml
│           ├── tauri.conf.json
│           ├── capabilities/
│           └── src/lib.rs
└── .github/
    └── workflows/
        └── release-desktop.yml

```

## 4. Patrón de Arquitectura y Patrones de Diseño

### Patrón de Arquitectura Principal: Hexagonal (Ports & Adapters) + Event-Driven Push (SSE)

* **Dominio aislado (`domain/` y `application/`):** Toda la lógica crítica (cálculo de costo en MXN, validación de saldo mínimo, reglas de idempotencia del ledger, transición de estados de cobro) debe ser pura e independiente de Hono, Postgres, Pey o el proveedor de LLM.

* **Adaptadores intercambiables (`adapters/`):** La comunicación con Pey, el proveedor upstream de LLMs y la base de datos implementan interfaces definidas en `ports/`. Esto permite ejecutar pruebas automatizadas deterministas con adaptadores *fake* en CI y usar adaptadores reales en producción sin tocar el dominio.

* **Push reactivo al cliente (SSE):** Los eventos de dominio (`BALANCE_LOW`, `PAYMENT_REQUIRED_402`, `CHARGE_PAID`, `THREAD_DONE`) se publican a un broker de eventos que los transmite por `GET /v1/events` (Server-Sent Events) tanto al companion Tauri como a la demo web.

### Patrones de Diseño obligatorios

1. **Adapter Pattern (`LlmProviderPort`, `PeyPaymentPort`):**

   * Encapsula las diferencias del proveedor upstream (vLLM en AWS o Cloud Run) y del API de Pey detrás de interfaces estables.

2. **Append-Only Ledger / Double-Entry Accounting (`ledger_entries`):**

   * Nunca actualizar `accounts.balance_mxn` de forma aislada. Toda recarga o consumo se ejecuta dentro de una transacción SQL ACID que inserta un registro inmutable en `ledger_entries` y actualiza el saldo materializado atómicamente.

3. **Idempotent Receiver Pattern (`POST /webhooks/pey`):**

   * El receptor de webhooks valida la firma criptográfica de Pey sobre el *raw body*, extrae el `charge_id` / `event_id` como `idempotency_key` único y ejecuta el abono con `ON CONFLICT DO NOTHING`, devolviendo `200 OK` en duplicados sin volver a sumar saldo.

4. **Proxy + Interceptor / Decorator Pattern (`POST /v1/chat/completions`):**

   * **Pre-interceptor:** autentica `Bearer sk-...`, verifica rate limit y valida que `balance_mxn >= min_required_mxn` (si no, emite evento SSE + crea cobro sugerido en Pey y retorna `HTTP 402`).

   * **Passthrough:** reenvía el request al proveedor upstream; si `stream: true`, inyecta `stream_options: { include_usage: true }` y retransmite chunks sin bloquear.

   * **Post-interceptor:** lee `usage.prompt_tokens` y `usage.completion_tokens`, calcula el costo exacto en MXN, descuenta atómicamente en el ledger y evalúa si `balance_mxn < low_balance_threshold`.

5. **Observer / Pub-Sub Pattern (`EventBroker`):**

   * Desacopla los casos de uso del transporte SSE; permite múltiples clientes conectados por usuario (p. ej. companion Tauri + pestaña web) recibiendo actualizaciones sincronizadas con *heartbeat* cada 25 s.

6. **Finite State Machine (Companion UI):**

   * Estados explícitos y excluyentes en el frontend: `IDLE`, `WORKING`, `THREAD_DONE`, `LOW_BALANCE`, `PAYMENT_PENDING_402`, `RECHARGED`. Ningún componente visual puede quedar en estados inconsistentes.

## 5. Modelo de Datos y Contratos de API

### Tablas mínimas en PostgreSQL

* `accounts`: `id (uuid)`, `handle (text, UNIQUE, para enlaces /fund/:handle)`, `email`, `phone_mx (nullable, para CoDi Push)`, `balance_mxn (numeric(12,4), NOT NULL DEFAULT 0)`, `low_balance_threshold_mxn (numeric(10,2) DEFAULT 2.00)`, `auto_push_enabled (boolean DEFAULT true)`, `routing_mode ('manual' | 'auto_saver' | 'auto_power')`, `created_at`.

* `api_keys`: `id`, `account_id (FK)`, `key_prefix`, `key_hash (sha256, UNIQUE)`, `revoked_at`, `created_at`. *(Nunca almacenar API keys en texto plano).*

* `codi_charges`: `id`, `account_id (FK)`, `pey_charge_id (UNIQUE)`, `method ('qr' | 'push' | 'link')`, `kind ('SELF_TOPUP' | 'FUND_MY_TOKENS')`, `supporter_name (nullable)`, `supporter_note (nullable, max 140 chars)`, `amount_mxn (numeric(10,2))`, `status ('PENDING' | 'PAID' | 'EXPIRED' | 'FAILED')`, `qr_payload`, `payment_url`, `paid_at`, `created_at`.

* `ledger_entries`: `id`, `account_id (FK)`, `type ('TOPUP_CODI' | 'USAGE_LLM' | 'ADJUSTMENT')`, `amount_mxn (numeric(12,4))`, `balance_after_mxn (numeric(12,4))`, `idempotency_key (UNIQUE)`, `metadata_json`, `created_at`.

* `usage_logs`: `id`, `account_id (FK)`, `model_id`, `prompt_tokens`, `completion_tokens`, `cost_usd (numeric(12,6))`, `cost_mxn (numeric(12,4))`, `http_status`, `created_at`.

### Endpoints obligatorios

| Método y Ruta | Propósito |
| ----- | ----- |
| `GET /health` | Healthcheck de producción (verifica conexión a BD). |
| `GET /v1/models` | Lista modelos habilitados en formato compatible con OpenAI + tarifas MXN. |
| `POST /v1/chat/completions` | Proxy compatible con OpenAI (normal y streaming) con control de saldo y `HTTP 402`. |
| `GET /v1/account/balance` | Retorna saldo actual, umbral, últimos movimientos y cobro pendiente si existe. |
| `POST /v1/charges/codi` | Crea un Mensaje de Cobro CoDi en Pey (`qr`, `push` o `link`) para `$10`, `$20`, `$50` MXN (o monto válido). |
| `POST /webhooks/pey` | Recibe confirmación firmada de Pey, valida firma e idempotencia, acredita saldo y emite evento SSE `CHARGE_PAID`. |
| `GET /v1/events` | Stream SSE autenticado que envía eventos en tiempo real al companion Tauri y a la web. |
| `POST /v1/threads/notify` | Webhook/endpoint ligero local o remoto para que un hook del IDE/agente notifique `THREAD_DONE` al companion. |
| `GET /fund/:handle` | Página pública "Fund My Tokens" (estilo Buy Me a Coffee) para comprar créditos prepagados de API a favor de `@handle` vía CoDi. |
| `POST /v1/charges/codi/fund` | Crea un cobro CoDi (`qr`, `push` o `link`) para abonar créditos de cómputo no retirables a un `@handle` con mensaje opcional. |

## 6. Directrices Estrictas para los Agentes

### Lo que SÍ se quiere (Objetivos obligatorios)

* **Código tipado de extremo a extremo:** Validar todos los payloads de entrada y variables de entorno con `zod` al arrancar el servidor.

* **Integración real con Pey:** Leer las credenciales únicamente desde variables de entorno (`PEY_API_KEY`, `PEY_WEBHOOK_SECRET`, `PEY_BASE_URL`, `UPSTREAM_LLM_API_KEY`, `UPSTREAM_LLM_BASE_URL`).

* **Aritmética financiera segura:** Usar centavos/enteros (micro-pesos) o `numeric` en Postgres; jamás confiar en punto flotante binario sin redondeo controlado para el ledger.

* **Frontend dual sin duplicación:** `apps/ui` debe detectar si corre dentro de Tauri (`window.__TAURI_INTERNALS__`) para habilitar controles nativos de ventana/tray, y degradar limpiamente a modo navegador para la **Demo Pública** del jurado.

* **Experiencia de demo en 1 clic:** Incluir en la Demo Pública Web un acceso de prueba claro (con instrucciones visibles) para que el jurado pruebe el flujo real sin barreras.

* **Tauri v2 limpio:** Ventana flotante compacta (`alwaysOnTop`, `transparent`, `decorations: false` configurable), ícono en *system tray* con menú rápido (Mostrar/Ocultar, Recargar \$20 MXN, Salir) y notificaciones nativas del sistema operativo.

### Lo que NO se debe hacer (Restricciones duras / Hard Constraints)

1. **NO hardcodear credenciales ni secretos** (llaves de Pey, llaves de vLLM o de los upstreams, CLABEs reales o tokens) en código fuente, `tauri.conf.json`, frontend ni commits.

2. **NO aceptar webhooks de Pey sin verificar firma criptográfica** en producción ni procesar cobros sin `idempotency_key` único en base de datos.

3. **NO usar APIs obsoletas de Tauri v1**. Usar exclusivamente Tauri v2 (`capabilities/`, `@tauri-apps/api/core`).

4. **NO infringir propiedad intelectual:** Prohibido incluir sprites, nombres o referencias visuales de personajes o marcas de terceros. Prohibido usar "Pey" o "CoDi" como nombre comercial propio.

5. **NO implementar funcionalidades de pasarela para terceros:** Nunca agregar campos para que otros comercios ingresen su propia CLABE o dispersar pagos a cuentas ajenas (viola Sección 7 del hackatón).

6. **NO usar `alert()`, `confirm()` o `prompt()`** en la UI; usar siempre toasts y modales internos no bloqueantes.

7. **NO devolver saldo negativo silencioso ni perder el conteo en streaming:** Si el cliente solicita `stream: true`, el proxy debe inyectar `include_usage: true` y registrar el consumo al finalizar el stream.

8. **NO bloquear la compilación de `apps/ui` por APIs exclusivas de escritorio:** La build web (`pnpm --filter ui build`) debe compilar y funcionar en cualquier navegador moderno de forma independiente.

## 7. Matriz de Validación Obligatoria (Correr en cada revisión / PR)

Antes de dar por terminada cualquier tarea, PR o iteración, el agente **DEBE ejecutar esta matriz** y reportar explícitamente el estado (`PASS` / `FAIL` / `BLOCKED`) de cada fila. No se permite declarar una tarea completa si existe un `FAIL` en prioridad **Crítica**.

| ID | Prioridad | Categoría | Qué validar | Verificación / Comando | Criterio de Aprobación (`PASS`) |
| ----- | ----- | ----- | ----- | ----- | ----- |
| **V-01** | Crítica | Tipado y Build | Compilación estricta de `shared`, `api` y `ui` | `pnpm -r typecheck && pnpm -r build` | Exit code `0`, cero errores TS ni imports rotos. |
| **V-02** | Crítica | Seguridad / Secretos | Cero secretos, CLABEs o API keys filtrados en el repo o bundle cliente | `git diff` + búsqueda de patrones (`sk-`, `PEY_`, `CLABE`) en `apps/ui/dist` | Cero coincidencias de secretos reales en código o bundle frontend. |
| **V-03** | Crítica | Proxy OpenAI | Compatibilidad real de `/v1/models` y `/v1/chat/completions` (normal + streaming) | Test automatizado con cliente oficial de OpenAI (`baseURL` apuntando al proxy) | Respuesta `200 OK`, chunks SSE válidos en streaming y `usage` capturado en ambos modos. |
| **V-04** | Crítica | Control de Saldo | Bloqueo `HTTP 402` cuando `balance_mxn` es insuficiente | Test de integración: cuenta con `$0.05 MXN` intenta llamada costosa | Retorna `402 Payment Required` con payload de cobro sin llamar al proveedor upstream. |
| **V-05** | Crítica | Contabilidad / Concurrencia | Cero saldo negativo ni carreras bajo peticiones paralelas | Test concurrente: 5 requests simultáneos con saldo justo para 1 | Exactamente los requests cubiertos pasan; el ledger suma igual a `accounts.balance_mxn`. |
| **V-06** | Crítica | Webhook Pey (Firma) | Rechazo de webhooks con firma inválida o payload alterado | Test `POST /webhooks/pey` con firma mala / ausente | Retorna `401`/`403` y no modifica `codi_charges` ni `ledger_entries`. |
| **V-07** | Crítica | Webhook Pey (Idempotencia) | Reintento duplicado del mismo pago CoDi no duplica saldo | Enviar el mismo webhook firmado `PAID` 3 veces seguidas | Saldo aumenta exactamente 1 vez; 1 solo registro en `ledger_entries`; respuesta `200 OK`. |
| **V-08** | Alta | Flujo CoDi (QR + Push) | Creación de cobros por `qr` y `push` vía adaptador Pey | Test de integración contra sandbox/producción Pey + validación de respuesta | Se persiste `pey_charge_id` y el cliente recibe `qr_payload` o confirmación de `push`. |
| **V-09** | Alta | Tiempo Real (SSE) | Notificación instantánea al companion en `402`, `BALANCE_LOW`, `CHARGE_PAID` y `THREAD_DONE` | Test de suscripción a `GET /v1/events` mientras se disparan los 4 eventos | Todos los eventos llegan ordenados en `< 500 ms` con esquema Zod válido y heartbeat activo. |
| **V-10** | Alta | Máquina de Estados UI | Transiciones limpias del companion (`IDLE` → `LOW_BALANCE`/`402` → `RECHARGED`) | Prueba manual o Playwright en `apps/ui` | Cero errores en consola del navegador; saldo y botones sincronizados tras cada evento. |
| **V-11** | Alta | Tauri v2 Desktop | Compilación Rust del cascarón desktop y permisos v2 válidos | `cd apps/desktop/src-tauri && cargo check` | Exit code `0`, cero warnings críticos ni referencias a Tauri v1. |
| **V-12** | Alta | Multiplataforma CI | Workflow de GitHub Actions válido para Linux, Windows y macOS | Validación YAML de `.github/workflows/release-desktop.yml` | Matriz incluye `ubuntu-latest`, `windows-latest` y `macos-latest` con `tauri-apps/tauri-action`. |
| **V-13** | Crítica | Reglas del Hackatón | Cumplimiento de Secciones 6, 7, 9 y 10 | Revisión de nombres, assets y endpoints | Sin marcas de terceros en la identidad del producto, sin pagos a cuentas ajenas, Demo Pública web operativa. |
| **V-14** | Media | Resiliencia / UX | Recuperación ante desconexión de SSE o timeout del proveedor upstream | Simular caída de red en UI y timeout 504 upstream | El cliente SSE reconecta automáticamente con backoff; timeout upstream no descuenta saldo al usuario. |
| **V-15** | Media (Fase 2) | Fund My Tokens | Enlace `/fund/:handle` acredita saldo de cómputo (no retirable) con idempotencia y evento SSE `GIFT_RECEIVED` | Simular pago en `/fund/:handle` + verificar webhook y notificación en companion | Saldo del `@handle` sube 1 sola vez, Kubo muestra el mensaje del patrocinador y nunca ofrece retiro a efectivo. |

### Formato de reporte obligatorio al cerrar cada iteración del agente

Al terminar cualquier cambio, el agente debe incluir al final de su respuesta un bloque breve con:

1. **Archivos modificados y propósito.**

2. **Resumen de la Matriz de Validación (`V-01` a `V-14`):** cuáles se ejecutaron (`PASS`/`FAIL`), cuáles quedaron `N/A` por alcance del cambio y la evidencia de comando ejecutado.

3. **Riesgos abiertos o pendientes** antes del cierre de postulación y entrega (15 dic, 23:59), y su efecto en el presupuesto de la sección 9.
## 8. Fase 2 — Mejoras de Alto Impacto (SOLO después de pasar V-01 a V-13)

> **Regla de ejecución:** Ningún agente puede implementar features de Fase 2 mientras exista un `FAIL` en los criterios críticos (`V-01` a `V-07` y `V-13`) o falte la integración productiva base con Pey.

### 8.1 "Fund My Tokens" (Estilo Buy Me a Coffee con CoDi — Enlace de Pago)
* **Concepto:** Cada desarrollador obtiene un enlace público compartible (`https://tuapp.mx/fund/@handle`) que puede poner en su README de GitHub, perfil o bio. Cualquier amigo, cliente o usuario de su proyecto open-source puede comprarle **\$10, \$20 o \$50 MXN en créditos de API** vía CoDi (0% comisión) con una nota corta opcional (ej. *"Para que termines el PR"*).
* **Reacción en vivo:** Al confirmarse el webhook firmado de Pey, el saldo de cómputo se acredita en el ledger de `@handle` y el broker SSE dispara `GIFT_RECEIVED` → el companion de escritorio (Kubo) celebra en pantalla mostrando la nota y los tokens agregados.
* **Cumplimiento legal obligatorio (Sección 7 del Hackatón):**
  * Es estrictamente una **compra prepagada de créditos de cómputo** consumibles únicamente dentro del API proxy de la plataforma (sin retiro a efectivo ni dispersión a cuentas bancarias de terceros).
  * En la UI y textos de `/fund/:handle` usar siempre vocabulario de **compra de créditos/tokens de API** (ej. *"Fondea créditos de API para @handle"*, *"Créditos de cómputo no retirables en efectivo"*). Usa este vocabulario en todo el flujo..

### 8.2 Micro-animaciones y Audio Sutil (Web Audio API)
* Sintetizar dos tonos breves y discretos vía Web Audio API (sin archivos MP3 externos, con botón visible de *Mute*): un *ping* cálido al recibir `CHARGE_PAID` / `GIFT_RECEIVED` y un *chime* suave en `THREAD_DONE`.

### 8.3 Contador de "Comisiones Ahorradas con CoDi"
* Mostrar en el dashboard y en el companion el acumulado real: *"Comisión pagada con CoDi: \$0.00 MXN · Ahorrado vs. tarjeta/agregador (~5.5% + fijo)"*, cuantificando el valor de CoDi en micropagos de \$10–\$20 MXN.

### 8.4 Auto-Router Inteligente (Strategy Pattern)
* Implementar `ModelRoutingStrategy` en `domain/` con un switch en el companion:
  * **`auto_saver`:** prompts cortos o tareas rutinarias se enrutan al modelo Mini; prompts extensos o de arquitectura/diseño pueden usar el modelo predeterminado o el Pro si está encendido.
  * **`manual`:** respeta estrictamente el `model` enviado por el cliente.

### 8.5 Hook de 1 Línea para "Hilo Terminado" con Costo Exacto
* Documentar un hook mínimo (`curl -X POST .../v1/threads/notify`) integrable en scripts, Claude Code o Codex CLI para que Kubo anuncie en el escritorio cuándo terminó una tarea larga junto con el gasto exacto en MXN de esa sesión.

### 8.6 Pase de GPU ("el pago enciende la máquina") — prioridad de la entrega
* **Concepto:** El usuario compra con CoDi (QR, push o enlace) un **pase de tiempo** sobre una GPU. Al llegar el webhook firmado de Pey, el gateway enciende la GPU; el reloj del pase **empieza cuando la GPU está lista** (el arranque lo absorbe la plataforma) y la GPU se apaga al terminar el tiempo si nadie más la está usando.
* **Producto:** Pase mínimo de 1 hora, para que el arranque subsidiado se diluya. Precio de referencia: al menos el costo por hora de la GPU más un margen (p. ej. $48 MXN la hora en la L40S). Respetar el monto mínimo real de cobro de Pey.
* **UX:** Estado visible en el chat y en Kubo: pagado → encendiendo → lista (cuenta regresiva) → por terminar → apagada. Contador "Comisión pagada con CoDi: $0.00".
* **Reglas:** Idempotencia por `charge_id` (un webhook duplicado no extiende el pase dos veces); la GPU solo se enciende tras un pago acreditado; un tope de arranques subsidiados por cuenta al día; el pase se registra en el ledger como compra de servicio (no retirable).

## 9. Presupuesto de nube (restricción dura)

* **Créditos iniciales:** USD 500 en total: USD 300 en Google Cloud y USD 200 en AWS. Al 11 dic 2026 se han gastado ~USD 40 en AWS y ~USD 5 en Google Cloud (restan ~USD 160 y ~USD 295).
* **Bedrock:** no se usa para funciones nuevas. El carril del jurado no debe depender de Bedrock.
* **Tráfico gratuito** (vouchers, jurado, demos) **nunca enciende la GPU grande de AWS**: lo atiende el modelo Mini en Cloud Run, con escala a cero y un tope diario de minutos de GPU gratuitos.
* **Tráfico pagado** (Pase de GPU y saldo de API) sí puede encender la GPU de AWS, porque cada pase cubre su hora.
* **Costos fijos:** no deben quedar recursos detenidos que sigan cobrando (discos EBS, IPs públicas o snapshots de instancias que ya no se usan).
* **Alertas:** presupuestos con alerta en AWS Budgets y en Google Cloud Billing antes de llegar al 80% de los créditos de cada nube.
* Ningún cambio puede aumentar el gasto fijo diario sin declararlo en el reporte de la sección 7.
