import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { ChatRequest } from "../ports/services.js";

export type WebToolRunner = (name: string, rawArgs: string, signal?: AbortSignal) => Promise<string>;
export type FetchFn = typeof fetch;
export type LookupFn = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_OUTPUT_CHARS = 3_500;
const MAX_REDIRECTS = 3;
const USER_AGENT = "Clabe402/1.0 (+https://refillmx.app)";

type ChatTool = NonNullable<ChatRequest["tools"]>[number];

export const WEB_TOOLS: ChatTool[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Busca en internet noticias recientes (Google News RSS) y resúmenes enciclopédicos (Wikipedia).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Consulta de búsqueda clara y concisa." },
          lang: { type: "string", enum: ["es", "en"], description: "Idioma preferido: es (default) o en." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "Descarga y extrae el texto limpio de una URL pública http/https.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL completa empezando con https:// o http://." },
        },
        required: ["url"],
      },
    },
  },
];

export function webSearchSystemHint(now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(now);
  return `Hoy es ${today}. Tienes acceso a internet mediante las herramientas web_search y fetch_url. ` +
    "Cuando te pregunten por noticias, datos recientes, precios, resultados deportivos, clima o enlaces, " +
    "usa web_search o fetch_url antes de responder, y cita brevemente tus fuentes. " +
    "Si no encuentras un dato exacto tras buscar, dilo con honestidad.";
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

function isBlockedIpv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true;
  const inRange = (cidrBase: string, prefix: number) => {
    const base = ipv4ToInt(cidrBase)!;
    const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
    return (n & mask) === (base & mask);
  };
  return (
    inRange("0.0.0.0", 8) ||
    inRange("10.0.0.0", 8) ||
    inRange("100.64.0.0", 10) ||
    inRange("127.0.0.0", 8) ||
    inRange("169.254.0.0", 16) ||
    inRange("172.16.0.0", 12) ||
    inRange("192.0.0.0", 24) ||
    inRange("192.0.2.0", 24) ||
    inRange("192.168.0.0", 16) ||
    inRange("198.18.0.0", 15) ||
    inRange("198.51.100.0", 24) ||
    inRange("203.0.113.0", 24) ||
    inRange("224.0.0.0", 4) ||
    inRange("240.0.0.0", 4)
  );
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const version = isIP(ip);
  if (version === 4) return isBlockedIpv4(ip);
  if (version !== 6) return true;
  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const tail = ip.slice(7);
    if (isIP(tail) === 4) return isBlockedIpv4(tail);
    const hexParts = tail.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0]!, 16);
      const lo = parseInt(hexParts[1]!, 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        const mapped = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isBlockedIpv4(mapped);
      }
    }
    return true;
  }
  const firstHextet = parseInt(ip.split(":")[0] || "0", 16);
  if ((firstHextet & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((firstHextet & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((firstHextet & 0xff00) === 0xff00) return true; // ff00::/8 multicast
  return false;
}

const blockedHostnames = new Set(["localhost", "localhost.localdomain", "metadata.google.internal"]);

export async function assertSafePublicUrl(rawUrl: string, resolveHost: LookupFn): Promise<URL> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("URL inválida.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Solo se permiten URLs http o https.");
  }
  if (url.username || url.password) {
    throw new Error("No se permiten credenciales en la URL.");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host || blockedHostnames.has(host) || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Destino bloqueado por seguridad.");
  }
  const cleanHost = host.replace(/^\[|\]$/g, "");
  if (isIP(cleanHost)) {
    if (isBlockedIp(cleanHost)) throw new Error("IP privada o reservada no permitida.");
    return url;
  }
  const records = await resolveHost(cleanHost);
  if (!records.length) throw new Error("No se pudo resolver el dominio.");
  for (const record of records) {
    if (isBlockedIp(record.address)) throw new Error("IP privada o reservada no permitida.");
  }
  return url;
}

function decodeEntities(text: string): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ");
}

export function stripHtml(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article|br)>/gi, "\n")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n\s+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function clampText(text: string, max = MAX_OUTPUT_CHARS): string {
  return text.length <= max ? text : text.slice(0, max) + "\n…[truncado]";
}

async function readLimitedText(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (total + value.byteLength > maxBytes) {
        chunks.push(value.subarray(0, maxBytes - total));
        await reader.cancel().catch(() => undefined);
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

function parseRssItems(xml: string, limit = 6) {
  const items: Array<{ title: string; source: string; pubDate: string; link: string }> = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null && items.length < limit) {
    const block = match[1] ?? "";
    const tag = (name: string) => {
      const found = new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, "i").exec(block);
      return decodeEntities((found?.[1] ?? "").trim());
    };
    const title = tag("title");
    if (!title) continue;
    items.push({
      title,
      source: tag("source"),
      pubDate: tag("pubDate"),
      link: tag("link"),
    });
  }
  return items;
}

function combineSignal(timeoutMs: number, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export function createWebTools(deps: { fetchFn?: FetchFn; lookupFn?: LookupFn } = {}): WebToolRunner {
  const fetchFn = deps.fetchFn ?? fetch;
  const lookupFn: LookupFn = deps.lookupFn ?? ((hostname) => lookup(hostname, { all: true }));

  async function fetchPublicUrl(rawUrl: string, signal?: AbortSignal): Promise<string> {
    let currentUrl = await assertSafePublicUrl(rawUrl, lookupFn);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetchFn(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { "User-Agent": USER_AGENT, Accept: "text/html,application/json,text/plain;q=0.9,*/*;q=0.5" },
        signal: combineSignal(REQUEST_TIMEOUT_MS, signal),
      });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel().catch(() => undefined);
        const location = response.headers.get("location");
        if (!location || hop === MAX_REDIRECTS) throw new Error("Demasiadas redirecciones.");
        currentUrl = await assertSafePublicUrl(new URL(location, currentUrl).toString(), lookupFn);
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        return `Error HTTP ${response.status} al consultar ${currentUrl.toString()}`;
      }
      const contentType = response.headers.get("content-type") ?? "";
      const raw = await readLimitedText(response);
      const text = contentType.includes("html") ? stripHtml(raw) : raw.trim();
      return clampText(`URL: ${currentUrl.toString()}\n\n${text || "(contenido vacío)"}`);
    }
    throw new Error("No se pudo completar la consulta.");
  }

  async function searchWikipedia(query: string, lang: "es" | "en", signal?: AbortSignal): Promise<string> {
    const api = `https://${lang}.wikipedia.org/w/api.php`;
    const searchUrl = `${api}?action=query&list=search&srsearch=${encodeURIComponent(query)}&srlimit=3&utf8=1&format=json`;
    const response = await fetchFn(searchUrl, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "error",
      signal: combineSignal(REQUEST_TIMEOUT_MS, signal),
    });
    if (!response.ok) return "";
    const json = await response.json().catch(() => null) as {
      query?: { search?: Array<{ title?: string; snippet?: string }> };
    } | null;
    const hits = json?.query?.search ?? [];
    if (!hits.length) return "";
    const topTitle = hits[0]?.title;
    let extract = "";
    if (topTitle) {
      const summaryUrl = `${api}?action=query&prop=extracts&exintro=1&explaintext=1&exchars=900&titles=${encodeURIComponent(topTitle)}&utf8=1&format=json`;
      const summaryRes = await fetchFn(summaryUrl, {
        headers: { "User-Agent": USER_AGENT },
        redirect: "error",
        signal: combineSignal(REQUEST_TIMEOUT_MS, signal),
      }).catch(() => null);
      if (summaryRes?.ok) {
        const summaryJson = await summaryRes.json().catch(() => null) as {
          query?: { pages?: Record<string, { extract?: string }> };
        } | null;
        const page = Object.values(summaryJson?.query?.pages ?? {})[0];
        if (page?.extract) extract = page.extract.trim();
      }
    }
    const lines = hits.map((hit) => {
      const title = hit.title ?? "";
      const snippet = stripHtml(hit.snippet ?? "");
      return `- ${title}: ${snippet}`;
    });
    if (extract && topTitle) lines.unshift(`Resumen (${topTitle}): ${extract}`);
    return lines.join("\n");
  }

  async function searchNewsRss(query: string, lang: "es" | "en", signal?: AbortSignal): Promise<string> {
    const locale = lang === "en" ? "hl=en-US&gl=US&ceid=US:en" : "hl=es-419&gl=MX&ceid=MX:es-419";
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&${locale}`;
    const response = await fetchFn(url, {
      headers: { "User-Agent": USER_AGENT },
      redirect: "follow",
      signal: combineSignal(REQUEST_TIMEOUT_MS, signal),
    });
    if (!response.ok) return "";
    const xml = await readLimitedText(response);
    const items = parseRssItems(xml, 6);
    if (!items.length) return "";
    return items
      .map((item) => `- ${item.title}${item.source ? ` (${item.source})` : ""}${item.pubDate ? ` · ${item.pubDate}` : ""}`)
      .join("\n");
  }

  async function runWebSearch(query: string, lang: "es" | "en", signal?: AbortSignal): Promise<string> {
    const [wiki, news] = await Promise.allSettled([
      searchWikipedia(query, lang, signal),
      searchNewsRss(query, lang, signal),
    ]);
    const sections: string[] = [];
    if (news.status === "fulfilled" && news.value) {
      sections.push("### Noticias recientes (Google News RSS)\n" + news.value);
    }
    if (wiki.status === "fulfilled" && wiki.value) {
      sections.push(`### Wikipedia (${lang})\n` + wiki.value);
    }
    if (!sections.length) {
      return `No se encontraron resultados web para "${query}".`;
    }
    return clampText(sections.join("\n\n"));
  }

  return async (name, rawArgs, signal) => {
    let args: Record<string, unknown> = {};
    try {
      args = rawArgs.trim() ? (JSON.parse(rawArgs) as Record<string, unknown>) : {};
    } catch {
      return "Error: los argumentos de la herramienta no son JSON válido.";
    }
    try {
      if (name === "web_search") {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) return "Error: falta el parámetro query.";
        const lang = args.lang === "en" ? "en" : "es";
        return await runWebSearch(query.slice(0, 200), lang, signal);
      }
      if (name === "fetch_url") {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!url) return "Error: falta el parámetro url.";
        return await fetchPublicUrl(url, signal);
      }
      return `Error: herramienta desconocida "${name}".`;
    } catch (error) {
      return "Error al consultar la web: " + (error instanceof Error ? error.message : String(error));
    }
  };
}
