import type { Hono } from "hono";
import { serveStatic } from "@hono/node-server/serve-static";

/**
 * The web chat (apps/chat built with CHAT_BASE=/chat/), served by the gateway itself: same origin as /v1, so no CORS.
 * Public under INVITE_REQUIRED (see gate.ts): the page holds no key and a visitor explores it without one.
 */
export function mountChatSite(app: Hono, chatDist: string) {
  const chatPage = serveStatic({ path: chatDist + "index.html" });
  app.get("/chat", (c) => c.redirect("/chat/" + new URL(c.req.url).search, 301));
  app.get("/chat/", (c, next) => {
    // The page is the same for everyone; whether you may chat is decided by /v1 with your key, never by the HTML.
    c.header("Cache-Control", "no-cache");
    return chatPage(c, next);
  });
  // Unlisted entrance for a school visit: the chat with CoDi top-up enabled (the public chat has it off).
  app.get("/school=:name", (c) => {
    c.header("X-Robots-Tag", "noindex, nofollow");
    return c.redirect("/chat/?school=" + encodeURIComponent(c.req.param("name") ?? ""), 302);
  });
  app.get("/chat/privacidad.html", serveStatic({ path: chatDist + "privacidad.html" }));
  app.get("/chat/assets/*", serveStatic({ root: chatDist, rewriteRequestPath: (path) => path.replace(/^\/chat/, "") }));
  app.get("/chat/logo.png", serveStatic({ path: chatDist + "logo.png" }));
}
