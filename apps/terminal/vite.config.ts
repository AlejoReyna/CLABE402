import { resolve } from "node:path";
import { defineConfig } from "vite";

// Static site: build once, host anywhere (S3, Pages, Netlify…). Set VITE_GATEWAY_URL at build time
// to the gateway origin, and add this site's origin to the gateway's TERMINAL_ORIGINS for CORS.
export default defineConfig({
  build: {
    target: "es2022",
    rollupOptions: {
      input: { main: resolve(__dirname, "index.html"), privacidad: resolve(__dirname, "privacidad.html") },
    },
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5174,
    // In dev the gateway is proxied, so the page talks to its own origin and needs no CORS.
    proxy: { "/v1": "http://127.0.0.1:8787" },
  },
});
