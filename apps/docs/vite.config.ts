import { defineConfig } from "vite";

// Docs are a static, local-only site for now: no deploy target and no gateway calls.
export default defineConfig({
  build: { target: "es2022" },
  server: { host: "127.0.0.1", strictPort: true, port: 5175 },
  preview: { host: "127.0.0.1", port: 5175 },
});
