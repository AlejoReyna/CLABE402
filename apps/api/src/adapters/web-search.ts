import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { WebSearchProvider, WebSearchResult } from "../ports/services.js";

type FetchFn = typeof fetch;

const USER_AGENT = "Clabe402-WebTools/1.0 (+https://github.com/AlejoReyna/CodiTokens)";
const MAX_FETCH_BYTES = 256 * 1024;
const REDIRECTS = 3;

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

/** DuckDuckGo lite HTML: result anchors carry the real target in the `uddg` query parameter. */
export function parseDuckDuckGoHtml(html: string, count: number): WebSearchResult[] {
  const results: WebSearchResult[] = [];
  const anchor = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippet = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippets = [...html.matchAll(snippet)].map((m) => stripHtml(m[1] ?? ""));
  let index = 0;
  for (const match of html.matchAll(anchor)) {
    let url = decodeEntities(match[1] ?? "");
    try {
      const parsed = new URL(url, "https://duckduckgo.com");
      url = parsed.searchParams.get("uddg") ?? url;
    } catch { /* keep raw href */ }
    if (!url.startsWith("http")) continue;
    results.push({ title: stripHtml(match[2] ?? ""), url, snippet: snippets[index++] ?? "" });
    if (results.length >= count) break;
  }
  return results;
}

export type WebSearchOptions = {
  /** Tavily key; without it, DuckDuckGo HTML is used. */
  apiKey?: string;
  timeoutMs?: number;
  /** Tests only: allow http and private hosts against a local fixture. */
  allowPrivateHosts?: boolean;
  fetchFn?: FetchFn;
  lookupFn?: typeof lookup;
};

export class HttpWebSearch implements WebSearchProvider {
  constructor(private readonly options: WebSearchOptions = {}) {}

  private async publicFetch(rawUrl: string): Promise<Response> {
    const timeoutMs = this.options.timeoutMs ?? 8_000;
    let current = rawUrl;
    for (let hop = 0; hop <= REDIRECTS; hop++) {
      const url = new URL(current);
      if (url.protocol !== "https:" && !(this.options.allowPrivateHosts && url.protocol === "http:")) {
        throw new Error("Solo se permiten URLs HTTPS.");
      }
      if (!this.options.allowPrivateHosts) await this.assertPublicHost(url.hostname);
      const response = await (this.options.fetchFn ?? fetch)(url, {
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,text/plain,application/json;q=0.9,application/xhtml+xml;q=0.9" },
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        await response.body?.cancel().catch(() => undefined);
        if (!location || hop === REDIRECTS) throw new Error("Demasiadas redirecciones.");
        current = new URL(location, url).toString();
        continue;
      }
      return response;
    }
    throw new Error("Demasiadas redirecciones.");
  }

  /** SSRF guard: literal private IPs and hostnames resolving to them never reach fetch. */
  private async assertPublicHost(hostname: string): Promise<void> {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || !host.includes(".")) {
      throw new Error("Host no público.");
    }
    if (isIP(host)) {
      if (isPrivateIp(host)) throw new Error("IP no pública.");
      return;
    }
    const addresses = await (this.options.lookupFn ?? lookup)(host, { all: true, verbatim: true });
    if (!addresses.length || addresses.some((entry) => isPrivateIp(entry.address))) {
      throw new Error("El host resuelve a una IP no pública.");
    }
  }

  async search(query: string, count = 5): Promise<WebSearchResult[]> {
    if (this.options.apiKey) {
      const response = await (this.options.fetchFn ?? fetch)("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.options.apiKey}` },
        body: JSON.stringify({ query, max_results: count, search_depth: "basic" }),
        redirect: "error",
        signal: AbortSignal.timeout(this.options.timeoutMs ?? 8_000),
      });
      if (!response.ok) throw new Error(`Tavily HTTP ${response.status}`);
      const body = await response.json() as { results?: Array<{ title?: string; url?: string; content?: string }> };
      return (body.results ?? []).slice(0, count).map((r) => ({
        title: r.title ?? "", url: r.url ?? "", snippet: r.content ?? "",
      })).filter((r) => r.url.startsWith("http"));
    }
    const html = await this.text("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query));
    const results = parseDuckDuckGoHtml(html, count);
    if (!results.length) throw new Error("Sin resultados de búsqueda.");
    return results;
  }

  private async text(url: string): Promise<string> {
    const response = await this.publicFetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.text();
  }

  async fetch(url: string): Promise<{ url: string; title?: string; text: string }> {
    const response = await this.publicFetch(url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentType = response.headers.get("content-type") ?? "";
    if (!/text\/html|text\/plain|application\/json|application\/xml|text\/xml|application\/xhtml/.test(contentType)) {
      throw new Error("Tipo de contenido no legible como texto.");
    }
    let body = "";
    if (response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        body += decoder.decode(value, { stream: true });
        if (Buffer.byteLength(body) >= MAX_FETCH_BYTES) { await reader.cancel().catch(() => undefined); break; }
      }
    } else {
      body = (await response.text()).slice(0, MAX_FETCH_BYTES);
    }
    const title = stripHtml(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(body)?.[1] ?? "") || undefined;
    const text = stripHtml(body);
    if (!text) throw new Error("La página no devolvió texto legible.");
    return { url: response.url || url, ...(title ? { title } : {}), text };
  }
}
