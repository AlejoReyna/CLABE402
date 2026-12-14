import { defineConfig } from "vite";

const isPublicDocs = process.env.VITE_DOCS_PUBLIC === "1";

export default defineConfig({
  base: process.env.DOCS_BASE ?? "/",
  build: {
    target: "es2022",
    emptyOutDir: true,
  },
  server: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5177,
  },
  preview: {
    host: "127.0.0.1",
    strictPort: true,
    port: 5177,
  },
  plugins: [
    {
      name: "clabe402-docs-robots",
      transformIndexHtml(html) {
        const robots = isPublicDocs ? "index, follow" : "noindex, nofollow";
        const canonical = isPublicDocs
          ? '\n    <link rel="canonical" href="https://docs.clabe402.xyz/" />'
          : "";
        return html
          .replace("__DOCS_ROBOTS__", robots)
          .replace("<!-- __DOCS_CANONICAL__ -->", canonical);
      },
    },
  ],
});
