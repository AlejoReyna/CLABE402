import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { Hono } from "hono";
import type { Context } from "hono";
import { z } from "zod";
import type { AuditFilters, AuditStore } from "../adapters/audit-store.js";
import { EXPORT_ROWS } from "../adapters/audit-store.js";
import type { PostgresStore } from "../adapters/postgres.js";
import { apiError } from "../application/chat.js";
import type { GpuStatus } from "../domain/gpu-status.js";

/** GPU state for the jury, with where it runs (AWS EC2 or Google Cloud Run) when the gateway knows it. */
export type AuditGpuStatus = GpuStatus & {
  provider?: string; gpu?: string | null; region?: string | null; service?: string | null; model?: string; read_error?: string | null;
  instances?: number | null; min_instances?: number | null;
};

/**
 * /v1/audit: the jury's read-only view. Separate from /v1/admin on purpose: its own link-based login, its own
 * session table, GET only, and no dependency that can move money, change configuration or wake the GPU
 * (it never receives Charges, the warmup trigger or the admin store methods that write).
 */
type AuditDeps = {
  audit?: AuditStore;
  store: Pick<PostgresStore, "rate" | "health" | "adminErrorSummary">;
  gpuStatus?: () => Promise<AuditGpuStatus>;
  primaryModelId: string;
};

type Session = { id: string; grantId: string; label: string; expiresAt: string };

/** Query keys the access log keeps; anything else in the URL is dropped. */
const LOGGED_QUERY = ["status", "method", "kind", "result", "direction", "type", "account", "from", "to", "limit", "offset",
  "view", "format"];
const secretShape = z.string().regex(/^[A-Za-z0-9_-]{32}$/);

function ipHash(c: Context) {
  const ip = c.req.header("X-Forwarded-For")?.split(",").map((value) => value.trim()).find((value) => isIP(value));
  return ip ? createHash("sha256").update(ip).digest("hex").slice(0, 16) : "unknown";
}

function date(value: string | undefined) {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function filters(c: Context): AuditFilters {
  const query = (key: string) => c.req.query(key)?.slice(0, 40) || undefined;
  const number = (key: string) => {
    const value = Number(c.req.query(key));
    return Number.isFinite(value) ? Math.floor(value) : undefined;
  };
  const result: AuditFilters = {};
  for (const key of ["status", "method", "kind", "result", "direction", "type", "account"] as const) {
    const value = query(key);
    if (value) result[key] = value;
  }
  const limit = number("limit"), offset = number("offset"), from = date(query("from")), to = date(query("to"));
  if (limit !== undefined) result.limit = limit;
  if (offset !== undefined) result.offset = offset;
  if (from) result.from = from;
  if (to) result.to = to;
  return result;
}

function csv(rows: Record<string, unknown>[]) {
  const flat = rows.map((row) => Object.fromEntries(Object.entries(row).flatMap(([key, value]) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.entries(value).map(([inner, v]) => [key + "." + inner, v])
      : [[key, value]])));
  const columns = [...new Set(flat.flatMap((row) => Object.keys(row)))];
  // A leading = + - @ would run as a formula in a spreadsheet: prefix it with a quote.
  const cell = (value: unknown) => {
    const text = value === null || value === undefined ? "" : String(value);
    const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text) ? "'" + text : text;
    return /[",\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
  };
  return [columns.join(","), ...flat.map((row) => columns.map((column) => cell(row[column])).join(","))].join("\n") + "\n";
}

export function createAuditRouter(deps: AuditDeps) {
  const { audit, store } = deps;
  const app = new Hono<{ Variables: { session: Session; rows: number } }>();
  const bearer = (c: Context) => /^Bearer (\S+)$/i.exec(c.req.header("Authorization") ?? "")?.[1];

  app.use("*", async (c, next) => {
    if (!audit) return apiError(404, "not_found", "No encontrado.");
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex");
    const exchange = c.req.path.endsWith("/auth/exchange");
    const logout = c.req.path.endsWith("/auth/logout");
    // Only reads, plus the two login calls. Any other verb is refused before authentication.
    if ((exchange || logout) ? c.req.method !== "POST" : c.req.method !== "GET") {
      return apiError(405, "read_only", "El acceso de auditor es de solo lectura.");
    }
    const ip = ipHash(c);
    if (!await store.rate("audit:ip:" + ip, 600, 3600)) {
      return apiError(429, "rate_limit", "Demasiadas solicitudes. Intenta en un momento.");
    }
    if (exchange) return next();
    const token = bearer(c);
    const session = token ? await audit.session(token) : null;
    if (!session) return apiError(401, "invalid_session", "El enlace caducó o fue revocado. Pide uno nuevo.");
    if (!await store.rate("audit:session:" + session.id, 300, 3600)) {
      return apiError(429, "rate_limit", "Demasiadas solicitudes. Intenta en un momento.");
    }
    c.set("session", session);
    await next();
    const query = Object.fromEntries(LOGGED_QUERY.flatMap((key) => {
      const value = c.req.query(key);
      return value ? [[key, value.slice(0, 60)]] : [];
    }));
    audit.logAccess({
      grantId: session.grantId, sessionId: session.id, method: c.req.method,
      route: c.req.path.replace(/^.*\/v1\/audit/, "").slice(0, 120) || "/", query, status: c.res.status,
      ...(c.get("rows") !== undefined ? { rows: c.get("rows") } : {}), ipHash: ip,
    });
  });

  app.post("/auth/exchange", async (c) => {
    const ip = ipHash(c);
    if (!await store.rate("audit-exchange:ip:" + ip, 20, 3600)) {
      return apiError(429, "rate_limit", "Demasiados intentos. Intenta en un momento.");
    }
    const input = z.object({ secret: secretShape }).strict().safeParse(await c.req.json().catch(() => null));
    const session = input.success ? await audit!.exchange(input.data.secret) : null;
    audit!.logAccess({
      ...(session ? { grantId: session.grantId, sessionId: session.sessionId } : {}),
      method: "POST", route: "/auth/exchange", query: {}, status: session ? 200 : 401, ipHash: ip,
    });
    if (!session) return apiError(401, "invalid_link", "El enlace no es válido, caducó o fue revocado.");
    return c.json({ token: session.token, label: session.label, expires_at: session.expiresAt });
  });

  app.post("/auth/logout", async (c) => {
    const token = bearer(c);
    if (token) await audit!.logout(token);
    return c.json({ ok: true });
  });

  app.get("/me", (c) => {
    const session = c.get("session");
    return c.json({ label: session.label, expires_at: session.expiresAt, role: "auditor", read_only: true });
  });

  app.get("/summary", async (c) => c.json(await audit!.summary()));

  app.get("/payments", async (c) => {
    const page = await audit!.payments(filters(c));
    c.set("rows", page.items.length);
    return c.json(page);
  });

  app.get("/payments/:ref", async (c) => {
    const detail = await audit!.paymentDetail(c.req.param("ref"));
    if (!detail) return apiError(404, "not_found", "No existe ese cobro.");
    return c.json(detail);
  });

  app.get("/pey-events", async (c) => {
    const page = await audit!.peyEvents(filters(c));
    c.set("rows", page.items.length);
    return c.json(page);
  });

  app.get("/ledger", async (c) => {
    const page = await audit!.ledger(filters(c));
    c.set("rows", page.items.length);
    return c.json(page);
  });

  app.get("/integrity", async (c) => c.json(await audit!.integrity()));

  // Service status: reads the GPU in use (Cloud Run when configured, else the EC2 one) without ever waking it.
  app.get("/status", async (c) => {
    let health = "ok";
    try { await store.health(); } catch { health = "unavailable"; }
    const gpu = await deps.gpuStatus?.().catch(() => null);
    const errors = await store.adminErrorSummary(24);
    return c.json({
      // The model shown is the one on the GPU card (Gemma on Cloud Run), not the legacy primary upstream.
      health, model: gpu?.model ?? deps.primaryModelId, gpu: gpu ?? null,
      errors_24h: { total: errors.reduce((sum, row) => sum + row.count, 0),
        rows: errors.slice(0, 20).map(({ route, status, code, count, last_at }) => ({ route, status, code, count, last_at })) },
    });
  });

  app.get("/export", async (c) => {
    const view = c.req.query("view");
    const format = c.req.query("format") === "json" ? "json" : "csv";
    const options = { ...filters(c), limit: EXPORT_ROWS, offset: 0 };
    const page = view === "payments" ? await audit!.payments(options, EXPORT_ROWS)
      : view === "pey-events" ? await audit!.peyEvents(options, EXPORT_ROWS)
        : view === "ledger" ? await audit!.ledger(options, EXPORT_ROWS) : null;
    if (!page) return apiError(400, "invalid_view", "Elige payments, pey-events o ledger.");
    c.set("rows", page.items.length);
    const name = `clabe402-${view}-${new Date().toISOString().slice(0, 10)}.${format}`;
    c.header("Content-Disposition", `attachment; filename="${name}"`);
    if (format === "json") return c.json({ exported_at: new Date().toISOString(), view, items: page.items });
    c.header("Content-Type", "text/csv; charset=utf-8");
    return c.body(csv(page.items as Record<string, unknown>[]));
  });

  return app;
}
