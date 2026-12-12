import type { ChatRequest, WebSearchProvider } from "../ports/services.js";
import { redactSecrets } from "./secrets.js";
import { calculate } from "./calculator.js";

type ToolDef = NonNullable<ChatRequest["tools"]>[number];

/**
 * Server-executed tools. A model on a GPU has no internet by itself: it can only emit a
 * tool_call. When the client declares these two tools, the gateway executes them (web search /
 * URL fetch in adapters/web-search.ts) and loops the result back as a `tool` message; calls to
 * any other tool are returned to the client untouched. Coding agents bring their own tools and
 * are never routed through this path.
 */
export const WEB_SEARCH_TOOL = "web_search";
export const WEB_FETCH_TOOL = "web_fetch";
export const CURRENT_TIME_TOOL = "current_time";
export const CALCULATE_TOOL = "calculate";

/** Tools billed through Tavily (cap + per-call price). The rest are free, computed locally. */
export function isWebToolName(name: string): boolean {
  return name === WEB_SEARCH_TOOL || name === WEB_FETCH_TOOL;
}

/** Free server tools: they run locally, never hit Tavily, and are not billed. */
export function isFreeServerToolName(name: string): boolean {
  return name === CURRENT_TIME_TOOL || name === CALCULATE_TOOL;
}

export function isServerToolName(name: string): boolean {
  return isWebToolName(name) || isFreeServerToolName(name);
}

export const serverToolDefinitions: ToolDef[] = [
  {
    type: "function",
    function: {
      name: WEB_SEARCH_TOOL,
      description: "Busca en internet información actual o externa. Úsala cuando el dato puede haber cambiado, es posterior a tu entrenamiento o no lo conoces. Devuelve título, URL y resumen de cada resultado.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Pregunta o términos de búsqueda, en el idioma del usuario." },
          count: { type: "number", description: "Número de resultados (1-10, por defecto 5)." },
        },
        required: ["query"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: WEB_FETCH_TOOL,
      description: "Lee el contenido de una URL pública HTTPS y lo devuelve como texto plano. Úsala para abrir una fuente concreta de los resultados de web_search o una URL que el usuario compartió.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "URL completa https:// de la página a leer." },
        },
        required: ["url"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: CURRENT_TIME_TOOL,
      description: "Hora actual según el reloj del servidor. Devuelve la hora local en la zona indicada (por defecto America/Mexico_City), la UTC y el día de la semana en español. Úsala para cualquier pregunta sobre la fecha u hora actuales.",
      parameters: {
        type: "object",
        properties: {
          timezone: { type: "string", description: "Nombre de zona horaria IANA, p. ej. America/Mexico_City o Europe/Madrid. Por defecto America/Mexico_City." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: CALCULATE_TOOL,
      description: "Calculadora aritmética segura. Evalúa una expresión con + - * / % ^, paréntesis, decimales y las funciones sqrt, abs, round, floor, ceil, min, max, log, ln y exp. Úsala para cualquier cálculo numérico en vez de hacerlo de cabeza.",
      parameters: {
        type: "object",
        properties: {
          expression: { type: "string", description: "Expresión aritmética, p. ej. \"(1200 * 1.16) / 3\"." },
        },
        required: ["expression"],
      },
    },
  },
];

/** Only the Tavily-backed pair: what native Anthropic/OpenAI hosted web_search maps to. */
export const webToolDefinitions = serverToolDefinitions.filter((def) => isWebToolName(def.function.name));

function toolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const truncate = (text: string, max: number) => text.length <= max ? text : text.slice(0, max) + "…";

export type ServerToolSource = { title: string; url: string };

export type ServerToolExecution = {
  /** Tool result JSON handed back to the model. */
  text: string;
  /** True when the call actually hit Tavily (cache hits and duplicates are not charged). */
  charged: boolean;
  /** True when this is a web tool that ran against the provider (search/fetch), even if it failed. */
  webExecuted: boolean;
  sources: ServerToolSource[];
  query?: string;
  url?: string;
  domain?: string;
  /** True when the provider call failed (the text carries the error JSON). */
  failed?: boolean;
};

function domainOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

const errorExecution = (message: string): ServerToolExecution => ({
  text: JSON.stringify({ error: message }), charged: false, webExecuted: false, sources: [], failed: true,
});

export const DEFAULT_TIMEZONE = "America/Mexico_City";

function currentTime(args: Record<string, unknown>, now: Date): ServerToolExecution {
  const timezone = typeof args.timezone === "string" && args.timezone.trim()
    ? args.timezone.trim() : DEFAULT_TIMEZONE;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("es-MX", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", weekday: "long",
    });
  } catch {
    return errorExecution(`Zona horaria inválida: ${timezone}. Usa un nombre IANA como America/Mexico_City.`);
  }
  const parts = Object.fromEntries(formatter.formatToParts(now).map((p) => [p.type, p.value]));
  const weekday = String(parts.weekday ?? "").toLowerCase();
  const localIso = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`;
  return {
    text: JSON.stringify({ timezone, local_iso: localIso, utc_iso: now.toISOString(), weekday }),
    charged: false, webExecuted: false, sources: [],
  };
}

function freeExecution(text: string): ServerToolExecution {
  return { text, charged: false, webExecuted: false, sources: [] };
}

/**
 * Executes one server tool call. Failures come back as tool JSON so the model can recover honestly.
 * Free tools (current_time/calculate) run locally and need no provider; web tools require one.
 */
export async function executeServerToolDetailed(
  provider: WebSearchProvider | undefined, name: string, rawArguments: string,
  options: { now?: Date } = {},
): Promise<ServerToolExecution> {
  const args = toolArguments(rawArguments);
  try {
    if (name === CURRENT_TIME_TOOL) return currentTime(args, options.now ?? new Date());
    if (name === CALCULATE_TOOL) {
      const expression = String(args.expression ?? "").trim();
      if (!expression) return errorExecution("calculate requiere expression.");
      try {
        return freeExecution(JSON.stringify({ expression, result: calculate(expression) }));
      } catch (error) {
        return errorExecution(error instanceof Error ? error.message : "La expresión no se pudo evaluar.");
      }
    }
    if (!provider || provider.enabled === false) {
      return errorExecution("La búsqueda web no está disponible en este despliegue.");
    }
    if (name === WEB_SEARCH_TOOL) {
      const query = String(args.query ?? "").trim();
      if (!query) return errorExecution("web_search requiere query.");
      const count = typeof args.count === "number" && Number.isFinite(args.count)
        ? Math.min(10, Math.max(1, Math.round(args.count))) : 5;
      const detailed = provider.searchDetailed
        ? await provider.searchDetailed(query.slice(0, 400), count)
        : { results: await provider.search(query.slice(0, 400), count), charged: true };
      return {
        text: redactSecrets(JSON.stringify({
          query,
          results: detailed.results.map((r) => ({ title: r.title, url: r.url, snippet: truncate(r.snippet, 500) })),
        })),
        charged: detailed.charged,
        webExecuted: true,
        sources: detailed.results.map((r) => ({ title: r.title, url: r.url })),
        query,
      };
    }
    if (name === WEB_FETCH_TOOL) {
      const url = String(args.url ?? "").trim();
      if (!url) return errorExecution("web_fetch requiere url.");
      const detailed = provider.fetchDetailed
        ? await provider.fetchDetailed(url)
        : { page: await provider.fetch(url), charged: true };
      const page = detailed.page;
      return {
        text: redactSecrets(JSON.stringify({
          url: page.url, ...(page.title ? { title: page.title } : {}), text: truncate(page.text, 8_000),
        })),
        charged: detailed.charged,
        webExecuted: true,
        sources: [{ title: page.title ?? page.url, url: page.url }],
        url: page.url,
        domain: domainOf(page.url),
      };
    }
    return errorExecution(`Herramienta no soportada por el servidor: ${name}`);
  } catch (error) {
    console.error("web tool falló:", redactSecrets(name), error instanceof Error ? redactSecrets(error.name) : "error");
    return {
      text: JSON.stringify({ error: "La herramienta web no pudo completar la petición. Responde con lo que sabes y di que no pudiste verificarlo en internet." }),
      charged: false, webExecuted: true, sources: [], failed: true,
    };
  }
}

export async function executeServerTool(provider: WebSearchProvider, name: string, rawArguments: string): Promise<string> {
  return (await executeServerToolDetailed(provider, name, rawArguments)).text;
}

/** Stable key for de-duplicating identical calls within one request (name + normalized arguments). */
export function serverToolCallKey(name: string, rawArguments: string): string {
  const normalize = (value: unknown): unknown => {
    if (typeof value === "string") return value.trim().replace(/\s+/g, " ").toLowerCase();
    if (Array.isArray(value)) return value.map(normalize);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value as Record<string, unknown>).sort()
        .map((k) => [k, normalize((value as Record<string, unknown>)[k])]));
    }
    return value;
  };
  try {
    return name + "\n" + JSON.stringify(normalize(JSON.parse(rawArguments || "{}")));
  } catch {
    return name + "\n" + rawArguments.trim();
  }
}

/** Notice handed to the model when the per-request web tool budget runs out (LiteLLM-style, in Spanish). */
export const WEB_TOOL_LIMIT_NOTICE =
  "Esta turno ya usó su máximo número de búsquedas web (max_uses_exceeded). " +
  "La búsqueda web ya no está disponible en este turno, así que responde ahora usando solo los resultados de búsqueda anteriores.";
