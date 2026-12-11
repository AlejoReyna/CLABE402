import type { ChatRequest, WebSearchProvider } from "../ports/services.js";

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

export function isServerToolName(name: string): boolean {
  return name === WEB_SEARCH_TOOL || name === WEB_FETCH_TOOL;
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
];

function toolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const truncate = (text: string, max: number) => text.length <= max ? text : text.slice(0, max) + "…";

/** Executes one server tool call. Failures come back as tool JSON so the model can recover honestly. */
export async function executeServerTool(provider: WebSearchProvider, name: string, rawArguments: string): Promise<string> {
  const args = toolArguments(rawArguments);
  try {
    if (name === WEB_SEARCH_TOOL) {
      const query = String(args.query ?? "").trim();
      if (!query) return JSON.stringify({ error: "web_search requiere query." });
      const count = typeof args.count === "number" && Number.isFinite(args.count)
        ? Math.min(10, Math.max(1, Math.round(args.count))) : 5;
      const results = await provider.search(query.slice(0, 400), count);
      return JSON.stringify({ query, results: results.map((r) => ({
        title: r.title, url: r.url, snippet: truncate(r.snippet, 500),
      })) });
    }
    if (name === WEB_FETCH_TOOL) {
      const url = String(args.url ?? "").trim();
      if (!url) return JSON.stringify({ error: "web_fetch requiere url." });
      const page = await provider.fetch(url);
      return JSON.stringify({ url: page.url, ...(page.title ? { title: page.title } : {}), text: truncate(page.text, 8_000) });
    }
    return JSON.stringify({ error: `Herramienta no soportada por el servidor: ${name}` });
  } catch (error) {
    console.error("web tool falló:", name, error instanceof Error ? error.name : "error");
    return JSON.stringify({ error: "La herramienta web no pudo completar la petición. Responde con lo que sabes y di que no pudiste verificarlo en internet." });
  }
}
