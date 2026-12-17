<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/header-dark.svg">
    <source media="(prefers-color-scheme: light)" srcset="docs/img/header-light.svg">
    <img src="docs/img/header-light.svg" alt="CLABE402 v0.1.5 · Inferencia IA en MXN" width="760">
  </picture>
</p>

<p align="center">
  Modelos de pesos abiertos en una GPU NVIDIA RTX PRO 6000 de Google Cloud, con saldo en pesos mexicanos.<br>
  Recargas con CoDi, sin comisión, y lo usas desde el navegador o desde tus agentes de código.
</p>

> [!TIP]
> **AVISO:** El envío de códigos a correos de Gmail ya funciona. Desde el 17 de diciembre de 2026 los códigos llegan desde `codigos@clabe402.xyz`.

<p align="center">
  <a href="https://www.clabe402.xyz/chat/">Chat web</a> ·
  <a href="https://www.npmjs.com/package/clabe402">npm</a> ·
  <a href="#terminal">Terminal</a> ·
  <a href="#api-compatible-con-openai">API</a> ·
  <a href="https://docs.clabe402.xyz/#/infraestructura">Infraestructura</a>
</p>

**UPDATES post-16 de diciembre de 2026** · publicado el 16 de diciembre de 2026 a las 13:25 (hora de Monterrey, UTC-6)

- **Docs, nueva página [Infraestructura](https://docs.clabe402.xyz/#/infraestructura):** la GPU NVIDIA RTX PRO 6000 en Google Cloud Run con sus especificaciones oficiales, todos los servicios de AWS que se usan y el despliegue continuo (#113, 12:55).
- **Docs, Google Cloud al frente:** la portada de los docs y la página de Infraestructura ahora abren con la GPU y Google Cloud.
- **Landing, sección Historia CETis:** el video de la primera prueba real en la Secundaria Jasso (#114, 11:37).
- **Auditoría, la tarjeta GPU del jurado lee Google Cloud Run:** antes preguntaba a la EC2 g6e ya en desuso y marcaba «off»; ahora lee en solo lectura la RTX PRO 6000 (proveedor, GPU, región, servicio, modelo e instancias) sin encenderla (#116, 17:51). | https://www.clabe402.xyz/auditoria/#g=qvxLKipJrlfQ60_p1rLwiRFWQh9FEPcc
- **BUG: Chat, entrar con tu correo sin que se borre:** al pedir el código, el campo de 6 dígitos aparece en el mismo formulario y lo tecleado ya no se borra con los refrescos de la página (#119, 23:23).

**UPDATES 17 de diciembre de 2026** · publicado el 17 de diciembre de 2026 a las 12:35 (hora de Monterrey, UTC-6)

- **BUG: Correo, los códigos ya llegan a Gmail:** Gmail rechazaba los códigos porque Amazon SES los mandaba desde una dirección personal que no era del dominio y no pasaban DMARC. Ahora salen desde `codigos@clabe402.xyz`, el dominio verificado en SES, y el gateway tiene permiso para enviar con él (12:22, primer código recibido en Gmail).
- **Correo, registro de cada envío:** cada código deja un log `ses_email_sent` o `ses_email_failed`, y antes de mandar uno se saca el correo de la lista de supresión si había rebotado (#121, 03:00).
- **Casos de uso, un plan de acción para presentar el mismo día:** un usuario entró al chat web y en minutos tenía el plan que iba a presentar ese día; está en [Casos de uso](#casos-de-uso) (11:09).



> [!TIP]
> **AVISO:** El problema con el envío de códigos a correos de Gmail quedó resuelto el 17 de diciembre de 2026.

---

## La GPU: NVIDIA RTX PRO 6000 en Google Cloud

- **Dónde corre:** Google Cloud Run en `us-central1`, sobre media NVIDIA RTX PRO 6000 Blackwell (48 GB de VRAM).
- **Qué corre:** Gemma 4 26B en formato NVFP4, servido con vLLM; hasta 16 respuestas a la vez.
- **Cuándo cobra:** la GPU escala a cero sin tráfico y se enciende con el primer mensaje.
- **El resto:** AWS Lightsail corre el gateway, la base del libro mayor en MXN y el correo (Amazon SES).

Todo el detalle, con fuentes, en la página de [Infraestructura](https://docs.clabe402.xyz/#/infraestructura) de los docs.

---

## Chat web

<img src="docs/img/chat.jpg" alt="Chat de Clabe402 en el navegador" width="760">

Abre [clabe402.xyz/chat](https://www.clabe402.xyz/chat/). No instalas nada: recargas con CoDi desde el mismo chat y empiezas a escribir. Tus hilos viven solo en tu navegador.

Sin cuenta, el chat abre en **modo exploración**: puedes navegar, escribir (el borrador se guarda) y copiar comandos, pero enviar un mensaje pide activar el acceso. Las puertas para entrar son el popup «Activa tu acceso anticipado» —que se abre al enviar, al tocar la píldora de saldo `$0.00`, o al abrir un enlace `/chat/#RFL-…` con tu código, aunque el chat ya esté abierto— y el panel de saldo, con el código de voucher o el código de 6 dígitos de tu correo. El detalle está en [apps/chat/README.md](apps/chat/README.md).

---

## Casos de uso

### Un plan de acción para presentar el mismo día

<img src="docs/img/caso-plan-de-accion.jpg" alt="Conversación de WhatsApp con un usuario de Clabe402 que cuenta que el chat web le hizo un plan de acción; el nombre y la foto del contacto están difuminados" width="560">

El 17 de diciembre por la mañana, un usuario que solo tenía cuenta de Gmail entró a [clabe402.xyz/chat](https://www.clabe402.xyz/chat/) desde su laptop, con saldo en pesos. A los pocos minutos el chat ya le había armado un plan de acción, justo lo que iba a presentar ese día. Sin tarjeta ni cuenta en dólares, y sin instalar nada.

### Primera prueba real en la Secundaria Jasso

Con permiso de la dirección, probamos Clabe402 en la Secundaria Felipe de Jesús Jasso junto a Sergio, estudiante del CETis Montemorelos en su servicio social: solo saldo en pesos vía CoDi y los mismos modelos de frontera. El video está en la sección [Historia CETis](https://www.clabe402.xyz/#historia-cetis) de la landing.

---

## Terminal

<img src="docs/img/cli.png" alt="Menú de la CLI de Clabe402" width="760">

`clabe402` abre **Codex, Claude Code, OpenCode o Grok Build** con tu saldo en pesos. Configura la app por ti, sin que edites JSON, TOML ni variables de entorno, y al cerrarla te dice cuánto gastaste.

### Instalar

**1. Ten Node.js 22 o más nuevo.** Revisa tu versión con:

```sh
node -v
```

Si te sale una versión menor a `v22`, instala la LTS desde [nodejs.org](https://nodejs.org/).

**2. Ten la app que quieres abrir** (Codex, Claude Code, OpenCode o Grok Build). Si no la tienes, `clabe402` te muestra el comando oficial para instalarla en tu sistema; nunca instala programas por ti.

**3. Corre `clabe402`.** Elige una de las dos formas:

```sh
# Sin instalar nada, siempre con la última versión
npx clabe402

# O instálalo una vez y úsalo como comando
npm i -g clabe402
clabe402
```

Para comprobar que quedó bien:

```sh
clabe402 --version   # 0.1.5
clabe402 doctor      # revisa servidor, sesión, modelos y apps; no cobra ni enciende la GPU
```

> Con `npx`, pon `npx` delante de cada comando de esta guía: `npx clabe402 saldo`, `npx clabe402 codex`, etc.

### Primera vez: vincular tu cuenta

1. Corre `clabe402` (o directo `clabe402 codex`). Sin sesión, la CLI abre `/vincular` en tu navegador y muestra un código `XXXX-XXXX`.
2. Comprueba que el código del navegador sea el mismo que el de la terminal y elige **Aprobar**.
3. Listo: la terminal recibe su propia llave para tu misma cuenta y tu mismo saldo.

Si prefieres no usar el navegador:

```sh
clabe402 login --correo   # te llega un código de seis dígitos por correo
clabe402 login --voucher  # canjeas un voucher
clabe402 login --llave    # pegas una llave sk-refill-… que ya tengas
```

El dato se pega sin mostrarse y no queda en tu historial. Para cerrar la sesión en esta computadora:

```sh
clabe402 logout
```

### El menú

Con solo `clabe402` entras al menú: tus agentes de código, **Retomar tarea**, saldo, recargas y configuración.

- `↑` `↓` para moverte, `Enter` para abrir, `Esc` para salir.
- `m` cambia el modelo con el que abren tus apps.
- `?` muestra todos los comandos.
- La última línea enseña el comando que hace lo mismo que la fila marcada, para que lo puedas usar directo la próxima vez.

### Comandos

**Abrir una app con tu saldo**

```sh
clabe402 codex
clabe402 claude
clabe402 opencode
clabe402 grok
```

Antes de abrir la app revisa tu saldo, prepara el modelo y configura la app. Si no tienes saldo, te ofrece recargar; nada se cobra sin que lo elijas. Puedes agregar:

- `--modelo ID`: usa otro modelo del catálogo solo esta vez.
- `--sin-esperar`: no espera a que la GPU esté lista.
- `-- ARGS`: todo lo que pongas después de `--` llega tal cual a la app. Por ejemplo, `clabe402 codex -- --help`.

Antigravity todavía no se puede conectar, porque su CLI (`agy`) solo habla la API de Gemini. `clabe402 antigravity` te explica por qué y no cambia nada.

**Retomar una tarea**

```sh
clabe402 seguir            # tu última sesión de Codex en esta carpeta
clabe402 seguir --claude   # tu última conversación de Claude Code en esta carpeta
```

También acepta `--modelo ID` (con qué modelo retomarla), `--mensaje TEXTO` (lo primero que le dice al modelo) y `--resumen`, `--resume` o `--nuevo` (pasarla como resumen, forzar el historial o empezar de cero).

**Saldo y recargas**

```sh
clabe402 saldo         # tu saldo y tu último pedido
clabe402 uso           # lo que gastaste hoy, por modelo
clabe402 recargar 20   # cobro CoDi de $10, $20 o $50 que apruebas tú
```

Sin monto, `recargar` cobra $20. Con `--push 55XXXXXXXX` te llega el cobro al celular y con `--qr` ves un QR; si ya guardaste tu celular con `clabe402 login --phone 55XXXXXXXX`, usa push sin que lo pidas. Agrega `--seguir` para que, al pagar, espere la GPU y retome tu última tarea de Codex. Dentro de Codex o Claude Code, cuando se acaba el saldo, puedes escribir `!clabe402 recargar` sin salir de la app.

**Modelos**

```sh
clabe402 modelos                         # catálogo y precios en MXN
clabe402 modelos --usar ID               # modelo con el que abren tus apps
clabe402 modelos --usar-predeterminado   # vuelve al modelo del servidor
clabe402 gpu                             # espera a que la GPU esté lista
```

**Ayuda**

```sh
clabe402 doctor        # revisa servidor, sesión, modelos y apps sin cobrar
clabe402 codex-setup   # solo escribe el perfil de Codex, sin abrirlo
clabe402 --help        # todos los comandos
clabe402 --version     # la versión instalada
```

### Qué toca en tu computadora

- **Codex:** un perfil aparte, `$CODEX_HOME/clabe402.config.toml`. Tu `config.toml` no cambia.
- **Claude Code:** nada permanente. Usa variables solo para ese proceso y un archivo temporal que se borra al salir.
- **OpenCode y Grok Build:** agregan solo el proveedor `clabe402` a su configuración.
- Antes de cambiar un archivo guarda una copia `.clabe402-backup-AAAAMMDD-HHMMSS`. Si el archivo está roto, lo deja igual y no abre la app.
- Tu sesión vive en `~/.config/clabe402/config.json`, con permisos 600.

Más detalles, variables de entorno y códigos de salida en [apps/cli](apps/cli/README.md).

---

## API compatible con OpenAI

La API habla el formato de OpenAI Chat Completions, así que la puedes usar con tu llave de Clabe402 desde tus propios scripts:

```sh
curl https://www.clabe402.xyz/v1/chat/completions \
  -H "Authorization: Bearer $CLABE402_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemma-4-26b",
       "messages":[{"role":"user","content":"Hola"}]}'
```

---

## Cómo funciona

- **Saldo:** recargas $10, $20 o $50 con CoDi (push al celular o QR). Cuando se acaba, la API responde `402` y el chat ofrece recargar.
- **Modelo:** Gemma 4 26B en una GPU de Google Cloud Run que se enciende bajo demanda; el primer mensaje puede tardar un poco.
- **Búsqueda web:** el modelo puede buscar en internet cuando el dato cambia con el tiempo; cada búsqueda se cobra aparte y se ve en tu saldo.

---

## Desarrollo

Requiere Node.js 22+, pnpm 10 y PostgreSQL 16. Copia `env.example` a `.env`.

```bash
pnpm install --frozen-lockfile
pnpm --filter @refillmx/shared build
pnpm --filter api migrate
pnpm dev                # http://127.0.0.1:5173
```

```bash
pnpm -r typecheck && pnpm -r build
DATABASE_URL="$TEST_DATABASE_URL" pnpm --filter api migrate
pnpm --filter api test
```

---

## Más

- [Desarrollo, despliegue y operación](docs/DESARROLLO.md): Lightsail, GPU, imágenes, búsqueda web, hooks de hilo terminado.
- [Guía para agentes](AGENTS.md) · [Especificación](therealmasterprompt.md) · [Material de entrega](docs/ENTREGA.md)
