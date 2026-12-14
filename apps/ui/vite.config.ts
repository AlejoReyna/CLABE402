import { defineConfig } from "vite";

export default defineConfig({
  build: {
    target: "es2022",
    // acceso.html = /acceso (acceso anticipado; la portada / es public/home.html); index.html = panel web (/demo, /fund, /pay).
    rollupOptions: { input: { main: "index.html", acceso: "acceso.html", vincular: "vincular.html" } },
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5173,
    proxy: { "/v1": "http://127.0.0.1:8787", "/health": "http://127.0.0.1:8787" },
  },
});
