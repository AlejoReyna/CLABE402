import { defineConfig, type Plugin } from "vite";

/**
 * En desarrollo (vite dev), refleja el ruteo de producción de apps/api:
 *   /         -> home.html (landing page)
 *   /acceso   -> acceso.html (acceso anticipado)
 *   /demo     -> index.html (panel web)
 *   /vincular -> vincular.html (vinculación CLI)
 *   /chat     -> /chat/ (proxy a apps/chat en :5175)
 *   /docs     -> /docs/ (proxy a apps/docs en :5177)
 */
function landingRoutesPlugin(): Plugin {
  return {
    name: "clabe402-landing-routes",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const rawUrl = req.url ?? "/";
        const [pathname, query] = rawUrl.split("?");
        const suffix = query ? `?${query}` : "";
        if (pathname === "/" || pathname === "/index.html") {
          req.url = `/home.html${suffix}`;
        } else if (pathname === "/acceso" || pathname === "/acceso/") {
          req.url = `/acceso.html${suffix}`;
        } else if (pathname === "/demo" || pathname === "/demo/") {
          req.url = `/index.html${suffix}`;
        } else if (pathname === "/vincular" || pathname === "/vincular/") {
          req.url = `/vincular.html${suffix}`;
        } else if (pathname === "/chat") {
          res.statusCode = 301;
          res.setHeader("Location", `/chat/${suffix}`);
          res.end();
          return;
        } else if (pathname === "/docs") {
          res.statusCode = 301;
          res.setHeader("Location", `/docs/${suffix}`);
          res.end();
          return;
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [landingRoutesPlugin()],
  build: {
    target: "es2022",
    // home.html = portada / (landing page); acceso.html = /acceso (acceso anticipado); index.html = panel web (/demo, /fund, /pay).
    rollupOptions: { input: { main: "index.html", home: "home.html", acceso: "acceso.html", vincular: "vincular.html" } },
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5173,
    proxy: {
      "/v1": "http://127.0.0.1:8787",
      "/health": "http://127.0.0.1:8787",
      "/chat/": "http://127.0.0.1:5175",
      "/docs/": "http://127.0.0.1:5177",
    },
  },
});
