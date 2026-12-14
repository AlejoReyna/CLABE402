# Clabe402 Sentinel

Bot de Telegram que monitorea la GPU en Cloud Run (`clabe402-mini`, media RTX PRO 6000), el gateway y costos estimados. Corre **fuera** del contenedor GPU (p. ej. Lightsail).

**Producción (dic 2026):** tráfico 100 % **Clabe402 Mini** (Gemma 4 26B). **Nano** (Qwen3 1.7B) validado en dual aislado; usar `GCP_DEPLOYMENT_MODE=dual` cuando Nano esté en el catálogo ([docs/infra-gcp-dual-mini-nano.md](../../docs/infra-gcp-dual-mini-nano.md)).

## Características

- Máquina de estados: READY, STARTING, LOADING, IDLE, SCALED_TO_ZERO, DEGRADED, DOWN, OOM, UNKNOWN
- Capas explícitas: servicio desplegado, revisión lista, instancia activa, GPU asignada, modelo cargado, inferencia funcional, gateway funcional
- Perfiles **NORMAL** / **GRABACIÓN** / **JURADO** (solo cambian frecuencia y alertas; no tocan Cloud Run)
- Solo lectura GCP por defecto; inferencia de pago solo con `/prueba_confirmar` y `SENTINEL_ALLOW_PROBE=1`
- Modo `SENTINEL_MOCK=1` + fixtures para desarrollo sin credenciales

## BotFather

1. `/newbot` → nombre **Clabe402 Sentinel** → usuario `…_bot`
2. Copiar token → `TELEGRAM_BOT_TOKEN`
3. Obtener tu user id (`@userinfobot`) → `TELEGRAM_ALLOW_USER_IDS`
4. Opcional: id del grupo operaciones → `TELEGRAM_ALLOW_CHAT_IDS`

## Variables

Ver [.env.example](.env.example).

## Permisos GCP mínimos (cuenta de servicio dedicada)

Roles sugeridos en el proyecto:

- `roles/run.viewer`
- `roles/monitoring.viewer`

APIs: Cloud Run Admin API, Cloud Monitoring API.

**No** otorgar `run.admin`, `run.developer` ni permisos de modificación desde la cuenta del bot.

## Instalación local

```bash
cd /ruta/al/monorepo
pnpm install --frozen-lockfile
cp apps/sentinel/.env.example apps/sentinel/.env
# Editar .env: TELEGRAM_* y SENTINEL_MOCK=1
pnpm --filter @clabe402/sentinel test
pnpm --filter @clabe402/sentinel dev
```

## Despliegue en Lightsail (proceso host, no contenedor GPU)

```bash
# En la instancia que ya hospeda operaciones (SSH)
sudo mkdir -p /opt/clabe402-sentinel
sudo chown "$USER" /opt/clabe402-sentinel
git clone <repo> /opt/clabe402-sentinel/src
cd /opt/clabe402-sentinel/src
pnpm install --frozen-lockfile
pnpm --filter @clabe402/sentinel build
cp apps/sentinel/.env.example /opt/clabe402-sentinel/.env
# Editar /opt/clabe402-sentinel/.env (token Telegram, GCP JSON path, SENTINEL_MOCK=0)
```

### systemd

```ini
# /etc/systemd/system/clabe402-sentinel.service
[Unit]
Description=Clabe402 Sentinel Telegram monitor
After=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/clabe402-sentinel/src/apps/sentinel
EnvironmentFile=/opt/clabe402-sentinel/.env
ExecStart=/usr/bin/node /opt/clabe402-sentinel/src/apps/sentinel/dist/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now clabe402-sentinel
sudo journalctl -u clabe402-sentinel -f
```

### Docker Compose (alternativa)

```bash
cd apps/sentinel
docker compose up -d --build
```

## Comandos Telegram (español)

`/start` `/estado` `/gpu` `/modelo` `/rendimiento` `/salud` `/costos` `/uptime` `/errores` `/incidentes` `/prueba` `/grabacion` `/jurado` `/normal` `/silenciar` `/ayuda`

## Pruebas

```bash
pnpm --filter @clabe402/sentinel test
pnpm --filter @clabe402/sentinel simulate   # incidente simulado (gateway caído)
node scripts/guardia.test.mjs
```

## Recuperación y rollback

- **Reinicio:** systemd/Docker reinicia solo; estado en `SENTINEL_DATA_DIR/sentinel-state.json`
- **Rollback:** `git checkout <tag>` + `pnpm --filter @clabe402/sentinel build` + `systemctl restart clabe402-sentinel`
- **Desinstalar:** `systemctl disable --now clabe402-sentinel`, borrar `/opt/clabe402-sentinel`

## Compatibilidad guardia

Ver [docs/guardia-jurado.md](../../docs/guardia-jurado.md) y `scripts/guardia.mjs`, `scripts/ventana-mini.mjs`.

## Qué requiere credenciales reales

| Función | Mock | Producción |
|---------|------|------------|
| `/estado`, alertas gateway | ✓ | ✓ |
| Instancias / métricas Cloud Run | fixture | GCP SA |
| Inferencia `/prueba` | mock | `PROBE_API_KEY` + presupuesto |
| AWS g6e | N/A v1 | Futuro |

El gateway y la API **no se modifican**; Sentinel solo consume endpoints públicos o APIs de lectura GCP.