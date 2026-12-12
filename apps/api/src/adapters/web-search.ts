import { isIP } from "node:net";
import type { WebFetchResult, WebSearchProvider, WebSearchResult } from "../ports/services.js";

type FetchFn = typeof fetch;

const SEARCH_URL = "https://api.tavily.com/search";
const EXTRACT_URL = "https://api.tavily.com/extract";
const CACHE_TTL_MS = 15 * 60_000;
const CACHE_MAX = 128;
const MAX_URL_LENGTH = 2_000;

function ipv4Private(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const a = parts[0] ?? 0;
  const b = parts[1] ?? 0;
  return a === 0 || a === 10 || a === 127
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254) // link-local (cloud metadata)
    || (a === 100 && b >= 64 && b <= 127); // CGNAT
}

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) return ipv4Private(ip);
  if (isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fe80:") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique-local
    const mapped = /::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    return mapped ? ipv4Private(mapped[1]!) : false;
  }
  return true; // no es una IP: quien llama decide si bloquea por nombre
}

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)));
}

export function stripHtml(html: string): string {
  return decodeEntities(html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " "))
    .trim();
}

/** Cheap pre-validation before Tavily Extract: https only, bounded length, no localhost/private literal IPs. */
export function validateFetchUrl(rawUrl: string): string {
  if (rawUrl.length > MAX_URL_LENGTH) throw new Error("URL demasiado larga.");
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL inválida.");
  }
  if (url.protocol !== "https:") throw new Error("Solo se permiten URLs HTTPS.");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) throw new Error("Host no público.");
  if (isIP(host) && isPrivateIp(host)) throw new Error("IP no pública.");
  return url.toString();
}

type CacheEntry<T> = { value: T; expiresAt: number };

class TtlCache<T> {
  private readonly map = new Map<string, CacheEntry<T>>();

  constructor(
    private readonly ttlMs: number,
    private readonly max: number,
    private readonly now: () => number,
  ) {}

  get(key: string): T | undefined {
    const entry = this.map.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= this.now()) {
      this.map.delete(key);
      return undefined;
    }
    // Refresh recency: the oldest entry is the eviction victim.
    this.map.delete(key);
    this.map.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    this.map.delete(key);
    this.map.set(key, { value, expiresAt: this.now() + this.ttlMs });
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value as string;
      this.map.delete(oldest);
    }
  }
}

export type WebSearchOptions = {
  apiKey?: string;
  timeoutMs?: number;
  fetchFn?: FetchFn;
  /** Injectable clock for cache TTL tests. */
  now?: () => number;
  cacheTtlMs?: number;
  cacheMaxEntries?: number;
};

export class HttpWebSearch implements WebSearchProvider {
  readonly enabled: boolean;
  private readonly searchCache: TtlCache<WebSearchResult[]>;
  private readonly fetchCache: TtlCache<WebFetchResult>;

  constructor(private readonly options: WebSearchOptions = {}) {
    this.enabled = Boolean(options.apiKey);
    const now = options.now ?? (() => Date.now());
    this.searchCache = new TtlCache(options.cacheTtlMs ?? CACHE_TTL_MS, options.cacheMaxEntries ?? CACHE_MAX, now);
    this.fetchCache = new TtlCache(options.cacheTtlMs ?? CACHE_TTL_MS, options.cacheMaxEntries ?? CACHE_MAX, now);
  }

  private requireKey(): string {
    if (!this.options.apiKey) throw new Error("La búsqueda web no está configurada (falta WEB_SEARCH_API_KEY).");
    return this.options.apiKey;
  }

  private async tavily(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const response = await (this.options.fetchFn ?? fetch)(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.requireKey()}` },
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 8_000),
    });
    if (!response.ok) throw new Error(`Tavily HTTP ${response.status}`);
    return await response.json() as Record<string, unknown>;
  }

  async searchDetailed(query: string, count = 5): Promise<{ results: WebSearchResult[]; charged: boolean }> {
    const normalized = query.trim().toLowerCase().replace(/\s+/g, " ");
    const key = normalized + "\n" + count;
    const cached = this.searchCache.get(key);
    if (cached) return { results: cached, charged: false };
    const body = await this.tavily(SEARCH_URL, { query, max_results: count, search_depth: "basic" });
    const raw = Array.isArray(body.results) ? body.results as Array<{ title?: string; url?: string; content?: string }> : [];
    const results = raw.slice(0, count).map((r) => ({
      title: r.title ?? "", url: r.url ?? "", snippet: r.content ?? "",
    })).filter((r) => r.url.startsWith("http"));
    this.searchCache.set(key, results);
    return { results, charged: true };
  }

  async search(query: string, count = 5): Promise<WebSearchResult[]> {
    return (await this.searchDetailed(query, count)).results;
  }

  async fetchDetailed(url: string): Promise<{ page: WebFetchResult; charged: boolean }> {
    const validated = validateFetchUrl(url);
    const cached = this.fetchCache.get(validated);
    if (cached) return { page: cached, charged: false };
    const body = await this.tavily(EXTRACT_URL, { urls: [validated], extract_depth: "basic", format: "text" });
    const results = Array.isArray(body.results) ? body.results as Array<{ url?: string; raw_content?: string }> : [];
    const first = results[0];
    if (!first?.raw_content) throw new Error("Tavily Extract no devolvió contenido para la URL.");
    const page: WebFetchResult = { url: first.url ?? validated, text: first.raw_content };
    this.fetchCache.set(validated, page);
    return { page, charged: true };
  }

  async fetch(url: string): Promise<WebFetchResult> {
    return (await this.fetchDetailed(url)).page;
  }
}
