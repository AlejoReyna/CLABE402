# apps/docs: documentación de RefillMX (borrador)

Sitio estático (Vite, sin dependencias de runtime) con la documentación pública de la API.
**Aún no se publica**: no está en el Dockerfile ni en ningún workflow de deploy, y el HTML lleva
`noindex`. Solo se corre en local.

```sh
pnpm --filter docs dev       # http://127.0.0.1:5175
pnpm --filter docs build     # genera apps/docs/dist (no se sube a ningún lado)
```

- Contenido: `src/pages.ts` (una función por página; el orden del arreglo `pages` es el del menú).
- Águila de fondo: `src/aguila.png`, silueta blanca sacada del canal alfa de `docs/marca/logo-original-2048.png`.
- Los ejemplos usan `$REFILLMX_BASE_URL` y `$REFILLMX_API_KEY`; no pongas URLs de producción ni llaves reales.
