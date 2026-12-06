import { defineConfig } from "vite";

export default defineConfig({
  build: { target: "es2022" },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5173,
    proxy: {
      "/v1": "http://127.0.0.1:8787",
      "/health": "http://127.0.0.1:8787",
      "/badge": "http://127.0.0.1:8787",
    },
  },
});
