import { resolve } from "node:path";
import { defineConfig } from "vite";

// Served by the gateway at /admin/ (same origin, no CORS). ADMIN_BASE=/ builds it for the root instead.
// Standalone deploys set VITE_GATEWAY_URL at build time to point at the gateway (see ADMIN_ORIGINS on the API).
export default defineConfig({
  base: process.env.ADMIN_BASE ?? "/admin/",
  build: {
    target: "es2022",
    rollupOptions: { input: { main: resolve(__dirname, "index.html"), auditoria: resolve(__dirname, "auditoria.html") } },
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5176,
    proxy: { "/v1": "http://127.0.0.1:8787", "/health": "http://127.0.0.1:8787" },
  },
});
