import { isIP } from "node:net";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { serveStatic } from "@hono/node-server/serve-static";
import { isPrivateIp } from "../adapters/web-search.js";
import { isHispanicIp } from "../domain/hispanic-ip.js";

export type LandingLanguage = "es" | "en";
export const languageCookie = "c402_lang";

const asLanguage = (value: string | undefined): LandingLanguage | undefined =>
  value === "es" || value === "en" ? value : undefined;

/**
 * The language the landing opens in: the one the visitor picked, or else Spanish in Spanish-speaking countries and
 * English everywhere else. Without a public IP (local development) it stays in Spanish. The IP is only looked up in
 * a table in memory; it is not stored, logged or sent anywhere.
 */
export function landingLanguage(chosen: string | undefined, forwardedFor: string | undefined): LandingLanguage {
  const picked = asLanguage(chosen);
  if (picked) return picked;
  const ip = forwardedFor?.split(",").map((value) => value.trim()).find((value) => isIP(value) && !isPrivateIp(value));
  return !ip || isHispanicIp(ip) ? "es" : "en";
}

/** The landing, at / and /portada. home.en.html is made from home.html at build time (apps/ui/vite.config.ts). */
export function mountLanding(app: Hono, uiDist: string) {
  const pages: Record<LandingLanguage, MiddlewareHandler> = {
    es: serveStatic({ path: uiDist + "home.html" }),
    en: serveStatic({ path: uiDist + "home.en.html" }),
  };
  const landing = (c: Context, next: () => Promise<void>) => {
    // ?lang= is what the ES/EN link in the header opens. It is remembered, and it can be shared.
    const picked = asLanguage(c.req.query("lang"));
    if (picked) {
      setCookie(c, languageCookie, picked, {
        httpOnly: true, secure: true, sameSite: "Lax", path: "/", maxAge: 365 * 86_400,
      });
    }
    // Same URL, two languages: neither the browser nor a proxy may reuse one visitor's page for another.
    c.header("Cache-Control", "private, no-cache");
    return pages[landingLanguage(picked ?? getCookie(c, languageCookie), c.req.header("X-Forwarded-For"))](c, next);
  };
  app.get("/", landing);
  app.get("/portada", (c, next) => {
    c.header("X-Robots-Tag", "noindex, nofollow");
    return landing(c, next);
  });
}
