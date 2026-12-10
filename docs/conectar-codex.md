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

```toml
[profiles.refillmx]
model = "qwen3.6-35b-a3b"
model_provider = "refillmx"

[model_providers.refillmx]
name = "Clabe402"
base_url = "https://refillmx.app/v1"
env_key = "REFILLMX_API_KEY"
wire_api = "responses"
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
codex -p refillmx
```

Para validar tu configuración de forma estricta puedes pasar `--strict-config`.

## Qué ocurre si te quedas sin saldo (HTTP 402)

Si tu cuenta no cubre la reserva mínima de la solicitud, el gateway responde `402 Payment Required` en formato de error de OpenAI incluyendo el enlace de pago CoDi en el mensaje (por ejemplo `https://refillmx.app/pay/<id>`). Abre el enlace o autoriza el cobro en Kubo y vuelve a enviar tu mensaje con la misma `REFILLMX_API_KEY`.
