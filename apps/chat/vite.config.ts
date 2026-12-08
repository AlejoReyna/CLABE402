import { resolve } from "node:path";
import { defineConfig } from "vite";

// Static site like apps/terminal: set VITE_GATEWAY_URL at build time and add this site's origin to the
// gateway's TERMINAL_ORIGINS (CORS). In dev /v1 is proxied to the local gateway, so no CORS is needed.
// CHAT_BASE=/chat/ builds it to be served by the gateway itself at /chat/ (same origin: no CORS, no extra hosting).
export default defineConfig({
  base: process.env.CHAT_BASE ?? "/",
  build: {
    target: "es2022",
    rollupOptions: {
      input: { main: resolve(__dirname, "index.html"), privacidad: resolve(__dirname, "privacidad.html") },
    },
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5175,
    proxy: { "/v1": "http://127.0.0.1:8787" },
  },
});
