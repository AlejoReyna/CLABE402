import type { MiddlewareHandler } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";

export const DEFAULT_DOCS_HOST = "docs.clabe402.xyz";
const DOCS_ROBOTS = "User-agent: *\nAllow: /\n";
const ASSET_PATH = /^\/assets\/[A-Za-z0-9._-]+$/;
const noopNext = async () => {};

/** Parses Host header (strips optional :port and trailing dot) and compares case-insensitively. */
export function isDocsHost(hostHeader: string | undefined, docsHost = DEFAULT_DOCS_HOST): boolean {
  if (!hostHeader) return false;
  const raw = hostHeader.trim().toLowerCase();
  if (!raw || raw.startsWith("[")) return false;
  const hostname = raw.split(":")[0]?.replace(/\.$/, "") ?? "";
  return hostname === docsHost.toLowerCase();
}

/**
 * Serves the static documentation site (apps/docs/dist) exclusively when the request arrives on
 * `docs.clabe402.xyz`. Mounted before the invite gate so public docs stay readable without a voucher,
 * while strictly isolating the docs host from /v1/*, /admin/*, /webhooks/* and mutating methods.
 */
export function docsHostSite(docsDist: string, docsHost = DEFAULT_DOCS_HOST): MiddlewareHandler {
  const indexHandler = serveStatic({ path: docsDist + "index.html" });
  const faviconHandler = serveStatic({ path: docsDist + "favicon.png" });
  const assetsHandler = serveStatic({ root: docsDist });

  return async (c, next) => {
    if (!isDocsHost(c.req.header("Host"), docsHost)) return next();

    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      c.header("Allow", "GET, HEAD");
      return c.text("Method Not Allowed", 405);
    }

    const path = c.req.path;

    if (path === "/robots.txt") {
      c.header("Cache-Control", "public, max-age=3600");
      return c.text(DOCS_ROBOTS);
    }

    if (path === "/" || path === "/index.html") {
      c.header("Cache-Control", "public, max-age=0, must-revalidate");
      const res = await indexHandler(c, noopNext);
      return res ?? c.text("Not Found", 404);
    }

    if (path === "/favicon.png") {
      c.header("Cache-Control", "public, max-age=86400");
      const res = await faviconHandler(c, noopNext);
      return res ?? c.text("Not Found", 404);
    }

    if (!path.includes("..") && ASSET_PATH.test(path)) {
      c.header("Cache-Control", "public, max-age=31536000, immutable");
      const res = await assetsHandler(c, noopNext);
      return res ?? c.text("Not Found", 404);
    }

    return c.text("Not Found", 404);
  };
}
