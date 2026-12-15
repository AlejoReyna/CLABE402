# CI en runner self-hosted macOS (`clabe402`)

> **Por defecto el CI corre en `ubuntu-latest`.** Para usar la Mac en `workflow_call` / deploy, crea la variable de repositorio `CI_RUNNER` con `["self-hosted","macOS","clabe402"]`; bórrala para volver a GitHub en esos flujos. Los **pull_request** siempre usan `ubuntu-latest` aunque exista `CI_RUNNER`. No uses el runner propio en un repositorio público.

Los workflows `ci.yml` y `deploy-api.yml` usan un runner propio en macOS con etiquetas **`self-hosted`**, **`macOS`** y **`clabe402`**. Registra el runner **antes de fusionar** el PR que activa esos workflows; si no hay runner en línea, los jobs quedan en cola.

`release-desktop.yml` sigue en runners hospedados por GitHub (matriz multiplataforma).

## Requisitos en la Mac

| Herramienta | Uso |
| --- | --- |
| **Docker Desktop** | Servicio PostgreSQL en CI, `docker build` (imagen `linux/amd64`). |
| **Node.js 22** | pnpm, builds y scripts de deploy. |
| **pnpm** | El workflow instala vía `pnpm/action-setup`; conviene tenerlo también en PATH local. |
| **AWS CLI v2** | Deploy a Lightsail (`aws lightsail …`). |
| **curl**, **git** | Checkout e instalación de `lightsailctl`. |

Opcional para depurar localmente: **Playwright** (`pnpm --filter api exec playwright install chromium` en macOS, sin `--with-deps`).

## Instalar el runner (rápido)

1. En GitHub: **Settings → Actions → Runners → New self-hosted runner** → elige **macOS** y copia el token de registro.
2. En la Mac:

```bash
mkdir -p ~/actions-runner && cd ~/actions-runner
curl -o actions-runner-osx-arm64-2.321.0.tar.gz -L \
  https://github.com/actions/runner/releases/download/v2.321.0/actions-runner-osx-arm64-2.321.0.tar.gz
# Intel: actions-runner-osx-x64-2.321.0.tar.gz desde la misma página de releases
tar xzf ./actions-runner-osx-*.tar.gz
./config.sh --url https://github.com/AlejoReyna/CLABE402 --token <TOKEN> \
  --labels clabe402 --name clabe402-mac
```

3. Servicio en segundo plano (reinicio automático):

```bash
sudo ./svc.sh install
sudo ./svc.sh start
sudo ./svc.sh status
```

4. Comprueba en GitHub que el runner aparece **Idle** con etiquetas `self-hosted`, `macOS`, `clabe402`.

Sustituye la versión del runner por la [última estable](https://github.com/actions/runner/releases) si la de arriba está desactualizada.

## Docker Desktop y un build manual

CI no cierra Docker. Si el daemon no responde y no hay procesos de Docker, un LaunchAgent del usuario (`~/Library/LaunchAgents/com.clabe402.docker-desktop.plist`) abre Docker Desktop en segundo plano y lo vuelve a abrir si el runner lo termina al acabar el job. Si Docker ya está arrancando, CI solo espera (hasta ocho minutos).

Ese agente y un job de Actions comparten la misma Mac que un `docker build` a mano. Mientras publicas la imagen o haces el deploy a Lightsail, para el runner para que el job no arranque Docker a medias ni el runner lo marque como proceso huérfano:

```bash
cd ~/actions-runner
sudo ./svc.sh stop
```

O en GitHub: **Settings → Actions → Runners** → quita la etiqueta `clabe402` (o para el runner) hasta que termine el build. Para volver:

```bash
sudo ./svc.sh start
```

Si hace falta cerrar Docker y que no se reabra solo:

```bash
launchctl bootout "gui/$(id -u)/com.clabe402.docker-desktop"
```

## Comportamiento del CI en macOS

| Job | Notas |
| --- | --- |
| **api** | Playwright: `playwright install chromium` (sin `--with-deps`). Postgres vía contenedor de servicio (Docker). |
| **docker** | `docker build --platform linux/amd64`. |
| **desktop** | **Omitido** en macOS (`if: runner.os == 'Linux'`). Los pushes a `main` que solo tocan `apps/desktop/**` ya están en `paths-ignore` de `deploy-api.yml`. Kubo se prueba al publicar con `release-desktop.yml`. |
| **deploy** | `lightsailctl` se descarga para `darwin-arm64` o `darwin-amd64` según la CPU. |

## Actualizar o reemplazar el runner

```bash
cd ~/actions-runner
sudo ./svc.sh stop
./config.sh remove   # o desregistrar desde la UI de GitHub
# Volver a descargar, config.sh con las mismas etiquetas, svc.sh install/start
```

## Referencia

- Resumen de pipelines: [CI-CD.md](./CI-CD.md)