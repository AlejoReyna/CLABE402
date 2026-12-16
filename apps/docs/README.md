# apps/docs — Documentación pública de Clabe402 (`docs.clabe402.xyz`)

Sitio estático (Vite 6, TypeScript estricto, CSS propio, cero dependencias de runtime) con la documentación técnica de **Clabe402**.
No realiza llamadas al gateway, no incluye formularios de llaves, no usa fuentes remotas ni analítica y no dispara cobros ni GPUs.

## Desarrollo local

Requisitos: Node.js 22+ y pnpm 10.13.1.

```sh
pnpm install --frozen-lockfile
pnpm --filter docs dev        # http://127.0.0.1:5177
pnpm --filter docs typecheck  # verificación estricta de tipos
pnpm --filter docs build      # genera apps/docs/dist (con noindex por defecto)
pnpm --filter docs preview    # sirve apps/docs/dist en http://127.0.0.1:5177
```

> Puerto `5177`: `5175` lo usa `apps/chat` y `5176` lo usa `apps/admin`.

### Variante de vista previa vs. variante pública indexable

- **Vista previa / local (por defecto):** `pnpm --filter docs build` inyecta `<meta name="robots" content="noindex, nofollow" />`.
- **Variante pública validada (`docs.clabe402.xyz`):**
  ```sh
  VITE_DOCS_PUBLIC=1 pnpm --filter docs build
  ```
  Inyecta `<meta name="robots" content="index, follow" />` y `<link rel="canonical" href="https://docs.clabe402.xyz/" />`.
  No se genera sitemap de fragmentos (`#/...`) porque los buscadores ignoran fragmentos hash.

## Estructura

- `src/pages.ts`: registro tipado con el orden de navegación, palabras clave de filtro y parser de rutas (`parseHash`).
- `src/components.ts`: helpers reutilizables y seguros (`esc`, bloques de código, pestañas, tablas, avisos, etiquetas de endpoint).
- `src/content/`:
  - `home.ts`: portada sin barra lateral y tarjeta interactiva «Tú envías / Tú recibes».
  - `getting-started.ts`: Inicio rápido, Chat web, CLI universal (`npx clabe402`) y Editores/configuración manual.
  - `billing.ts`: Pagos con CoDi y HTTP 402, Cuenta y saldo, y Recargas CoDi.
  - `inference.ts`: Autenticación, Modelos, Chat Completions, Responses y Messages.
  - `infrastructure.ts`: Infraestructura (AWS, Google Cloud Run y la GPU NVIDIA RTX PRO 6000).
  - `operations.ts`: Kubo y eventos SSE, Errores, Registro de cambios y recuperación ante rutas desconocidas.
- `src/main.ts`: enrutador hash con subanclas, filtro local, pestañas con teclado, menú móvil con `Escape` y restauración de foco, y copia con recuperación cuando el navegador deniega el portapapeles.
- `src/aguila.png` y `src/logo.png`: águila punteada generada a partir de `docs/marca/aguila-braille.txt`.
- `public/favicon.png`: derivado de la identidad original en `docs/marca/`.

## Pruebas recomendadas

```sh
pnpm --filter docs typecheck
pnpm --filter docs build
```

Para verificación en navegador (375 px, 768 px y 1440 px), levanta `pnpm --filter docs preview` y valida:
1. Todas las rutas (`#/` hasta `#/cambios`, más `#/chat-web`, `#/cli`, `#/responses`, `#/messages` y una ruta desconocida `#/no-existe`).
2. Cero desbordamiento horizontal de página, cero errores de consola y cero solicitudes de red a hosts externos.
3. Navegación con teclado en pestañas (`ArrowLeft`, `ArrowRight`, `Home`, `End`), menú móvil (`Escape` restaura foco) y copia al portapapeles tanto con permiso concedido como denegado.
4. Validez sintáctica de todos los bloques JSON y comandos de ejemplo.

## Aislamiento del despliegue del gateway antes de integrar a `main`

Actualmente `.github/workflows/deploy-api.yml` solo excluye:

```yaml
paths-ignore:
  - 'apps/desktop/**'
  - 'docs/**'
  - '**/*.md'
```

Esto **no cubre** `apps/docs/**` ni `pnpm-lock.yaml`. Si se integra `apps/docs` directamente a `main`, se disparará un despliegue completo del gateway en Lightsail.

Para evitar despliegues innecesarios sin ocultar cambios reales del backend o dependencias compartidas:
1. Agrega `'apps/docs/**'` a `paths-ignore` en `.github/workflows/deploy-api.yml` (mantén `pnpm-lock.yaml` fuera de `paths-ignore` para que actualizaciones reales de dependencias del gateway sí desplieguen; el ajuste único del lockfile al incorporar `apps/docs` se hace una sola vez).
2. Crea un workflow separado (por ejemplo `.github/workflows/deploy-docs.yml`) con `paths: ['apps/docs/**']` que ejecute `pnpm --filter docs typecheck`, `VITE_DOCS_PUBLIC=1 pnpm --filter docs build` y publique únicamente `apps/docs/dist`.

## Publicación estática sin gasto fijo adicional ($0 MXN/mes)

Opciones recomendadas sin costo fijo mensual:

1. **GitHub Pages (recomendada si ya usas GitHub Actions):**
   - Publica el artefacto estático `apps/docs/dist` con `actions/upload-pages-artifact` y `actions/deploy-pages`.
   - En Settings → Pages, configura el dominio personalizado `docs.clabe402.xyz` y activa **Enforce HTTPS**.
   - En DNS (GoDaddy / `domaincontrol.com`), crea un registro `CNAME`:
     - **Host / Nombre:** `docs`
     - **Valor / Apunta a:** `<usuario-u-org>.github.io` (por ejemplo `alejoreyna.github.io`)
     - **TTL:** `600` segundos (o el mínimo disponible).
2. **Cloudflare Pages (alternativa gratuita):**
   - Comando de compilación: `VITE_DOCS_PUBLIC=1 pnpm --filter docs build`
   - Directorio de salida: `apps/docs/dist`
   - Crea `CNAME` `docs` → `<proyecto>.pages.dev`.

## Validación DNS, TLS, caché y reversión

```sh
# 1) Verificar resolución DNS
dig +short CNAME docs.clabe402.xyz
dig +short A docs.clabe402.xyz

# 2) Verificar HTTPS, certificado y encabezados
curl -sSI https://docs.clabe402.xyz/

# 3) Confirmar ausencia de noindex en la variante pública
curl -sS https://docs.clabe402.xyz/ | grep -i robots
```

- **Caché:** `index.html` debe servirse con `Cache-Control: public, max-age=0, must-revalidate` (o caché corta) y los archivos con hash en `/assets/*` con `Cache-Control: public, max-age=31536000, immutable`.
- **Reversión rápida:** vuelve a ejecutar el workflow de publicación sobre el commit anterior conocido (o `git revert <commit>` en `apps/docs/`). Como el sitio es 100% estático e independiente del gateway, revertirlo nunca afecta la API, los pagos CoDi ni el chat.
