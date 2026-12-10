# Conectar Codex CLI a Clabe402

Clabe402 expone el endpoint `POST /v1/responses` compatible con la API Responses de OpenAI, permitiendo usar **Codex CLI** (`wire_api = "responses"`) con saldo prepagado en MXN vía CoDi.

## 1. Obtener tu API key

Obtén una clave `sk-refill-…` desde la demo web de Clabe402 (`https://refillmx.app`) o desde Kubo.

## 2. Configurar `~/.codex/config.toml`

Agrega el proveedor `refillmx` y selecciona el proveedor y modelo del gateway.

> **Importante (sintaxis TOML):** `model` y `model_provider` deben ir al principio de `~/.codex/config.toml` (antes de cualquier bloque `[...]`). Si prefieres conservar tu proveedor habitual por defecto, usa un perfil `[profiles.refillmx]`.

### Opción A: proveedor por defecto

```toml
model = "qwen3.6-35b-a3b"
model_provider = "refillmx"

[model_providers.refillmx]
name = "Clabe402"
base_url = "https://refillmx.app/v1"
env_key = "REFILLMX_API_KEY"
wire_api = "responses"
```

### Opción B: perfil dedicado (sin cambiar tu proveedor principal)

Desde Codex 0.134 un perfil es un archivo propio, `~/.codex/<nombre>.config.toml`, que se pone encima de `config.toml` al correr `codex -p <nombre>`. Las tablas `[profiles.<nombre>]` dentro de `config.toml` ya no se leen. `clabe402 login` escribe este archivo por ti (`~/.codex/clabe402.config.toml`):

```toml
model = "qwen3.6-35b-a3b"
model_provider = "clabe402"
model_context_window = 16384
model_auto_compact_token_limit = 12288

[model_providers.clabe402]
name = "Clabe402"
base_url = "https://refillmx.app/v1"
env_key = "CLABE402_API_KEY"
wire_api = "responses"
stream_idle_timeout_ms = 600000
request_max_retries = 2
```

Puedes consultar los modelos disponibles del catálogo en `GET https://refillmx.app/v1/models` (por defecto `qwen3.6-35b-a3b`).

## 3. Exportar la variable de entorno

```sh
export REFILLMX_API_KEY="sk-refill-tu-clave-aqui"
```

## 4. Ejecutar Codex CLI

Con la **Opción A** (proveedor por defecto):

```sh
codex
```

O en modo no interactivo:

```sh
codex exec "Explica este repositorio"
```

Con la **Opción B** (perfil dedicado):

```sh
CLABE402_API_KEY=sk-refill-… codex -p clabe402
```

Para validar tu configuración de forma estricta puedes pasar `--strict-config`.

## Qué ocurre si te quedas sin saldo (HTTP 402)

Si tu cuenta no cubre la reserva mínima de la solicitud, el gateway responde `402 Payment Required` en formato de error de OpenAI incluyendo el enlace de pago CoDi en el mensaje (por ejemplo `https://refillmx.app/pay/<id>`). Abre el enlace o autoriza el cobro en Kubo y vuelve a enviar tu mensaje con la misma `REFILLMX_API_KEY`.

## Cuando se te acaba el uso de ChatGPT: recarga desde Codex y sigue

La CLI `clabe402` (`apps/cli`) une las piezas sin salir de la terminal:

1. Dentro de Codex escribe `!clabe402 recargar` (el `!` corre un comando local). Se crea el cobro CoDi: push a tu banco si guardaste tu teléfono (`clabe402 login --phone 55XXXXXXXX`), o QR. Dentro de Codex el QR se abre como imagen porque Codex solo muestra las últimas líneas de un `!`.
2. Pagas. El webhook de Pey acredita el saldo y el gateway prende la GPU en ese momento (arranque de ~2.5 min).
3. Sal de Codex y corre `clabe402 seguir`: espera a que la GPU esté lista y abre tu última sesión con el perfil clabe402, pidiéndole que siga con la tarea. Codex no deja cambiar de proveedor a media sesión (`/model` sólo cambia de modelo dentro del mismo proveedor) ni al retomar ("Cannot change this thread's model provider"), así que si la sesión era de ChatGPT corre `codex fork <sesión> -p clabe402`: una copia con todo el historial. Si ya era de clabe402, `codex resume`.

Si la sesión no cabe en la ventana de la GPU (16k tokens; Codex manda ~8k de instrucciones propias en cada pedido), `seguir` abre una sesión nueva con un resumen de la tarea sacado del historial local de Codex (`~/.codex/sessions`): pedidos, últimos comandos y último mensaje. El razonamiento interno del modelo anterior no se pasa porque viene cifrado.
