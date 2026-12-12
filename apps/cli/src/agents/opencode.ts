import { homedir } from "node:os";
import { join } from "node:path";
import { findNodeAtLocation, parse, parseTree, printParseErrorCode, type ParseError } from "jsonc-parser";
import { isDeepStrictEqual } from "node:util";
import { readIfExists, updateFile } from "../fsutil.js";
import { ConfigFileError } from "./config-error.js";
import type { AgentAdapter } from "./types.js";

export const PROVIDER = "clabe402";

/**
 * OpenCode's global config folder. OpenCode 2 ignores OPENCODE_CONFIG and OPENCODE_CONFIG_CONTENT (so there
 * is no per-session file to point it at), but honors OPENCODE_CONFIG_DIR and XDG_CONFIG_HOME.
 */
export function opencodeDir(env: NodeJS.ProcessEnv = process.env) {
  return env.OPENCODE_CONFIG_DIR ?? join(env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "opencode");
}

/** opencode.jsonc wins when it exists (it may have comments), then opencode.json; a new file is .json. */
export async function opencodeConfigFile(env: NodeJS.ProcessEnv = process.env) {
  const dir = opencodeDir(env);
  for (const name of ["opencode.jsonc", "opencode.json"]) {
    const path = join(dir, name);
    const text = await readIfExists(path);
    if (text !== undefined) return { path, text };
  }
  return { path: join(dir, "opencode.json"), text: undefined };
}

export const majorVersion = (version?: string) => Number(/(\d+)\.\d+/.exec(version ?? "")?.[1] ?? NaN);

/**
 * The Clabe402 provider entry. OpenCode 2 uses providers/package/settings; OpenCode 1 (opencode-ai) used
 * provider/npm/options. Both read the key from CLABE402_API_KEY at runtime: the file never holds it.
 */
export function providerEntry(gateway: string, model: { id: string; label: string; contextWindow: number; maxOutputTokens: number; tools: boolean }, v1: boolean) {
  const limit = { context: model.contextWindow, output: model.maxOutputTokens };
  if (v1) {
    return {
      key: "provider",
      value: {
        name: "Clabe402",
        npm: "@ai-sdk/openai-compatible",
        options: { baseURL: gateway + "/v1", apiKey: "{env:CLABE402_API_KEY}" },
        models: { [model.id]: { name: model.label, tool_call: model.tools, limit } },
      },
    };
  }
  return {
    key: "providers",
    value: {
      name: "Clabe402",
      env: ["CLABE402_API_KEY"],
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: gateway + "/v1", apiKey: "{env:CLABE402_API_KEY}" },
      models: { [model.id]: { name: model.label, capabilities: { tools: model.tools }, limit } },
    },
  };
}

/**
 * Adds or replaces only providers.clabe402 (or provider.clabe402 for OpenCode 1). Comments, formatting,
 * other providers and every other setting stay byte for byte. A file that does not parse is not touched.
 */
export function upsertProvider(text: string | undefined, path: string, entry: ReturnType<typeof providerEntry>) {
  const source = text ?? "{\n  \"$schema\": \"https://opencode.ai/config.json\"\n}\n";
  const errors: ParseError[] = [];
  const root = parse(source, errors, { allowTrailingComma: true, disallowComments: false }) as unknown;
  if (errors.length) {
    throw new ConfigFileError(path, `no es JSON/JSONC válido (${printParseErrorCode(errors[0]!.error)} en la posición ${errors[0]!.offset})`);
  }
  if (!root || typeof root !== "object" || Array.isArray(root)) throw new ConfigFileError(path, "no contiene un objeto JSON");
  const current = (root as Record<string, unknown>)[entry.key];
  if (current !== undefined && (typeof current !== "object" || current === null || Array.isArray(current))) {
    throw new ConfigFileError(path, `"${entry.key}" no es un objeto`);
  }
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const unit = /\n( +|\t)"/.exec(source)?.[1] ?? "  ";
  const tree = parseTree(source, [], { allowTrailingComma: true, disallowComments: false })!;
  const lineIndent = (offset: number) => /^[ \t]*/.exec(source.slice(source.lastIndexOf("\n", offset - 1) + 1))![0];
  // Pretty JSON for a value, indented to sit at `indent`.
  const render = (value: unknown, indent: string) => JSON.stringify(value, null, unit).split("\n").join(eol + indent);
  const edit = (offset: number, length: number, content: string) => source.slice(0, offset) + content + source.slice(offset + length);

  const parent = findNodeAtLocation(tree, [entry.key]);
  const existing = parent && findNodeAtLocation(tree, [entry.key, PROVIDER]);
  let next: string;
  if (existing) {
    // Replace only the value of "clabe402".
    next = edit(existing.offset, existing.length, render(entry.value, lineIndent(existing.offset)));
  } else {
    const object = parent ?? tree;
    const [key, value] = parent ? [PROVIDER, entry.value] : [entry.key, { [PROVIDER]: entry.value }];
    const properties = object.children ?? [];
    const last = properties.at(-1);
    const outer = lineIndent(object.offset);
    const indent = properties[0] ? lineIndent(properties[0].offset) : outer + unit;
    const property = `${JSON.stringify(key)}: ${render(value, indent)}`;
    if (!last) {
      // Empty object: write it open, keeping whatever was around the braces.
      const close = object.offset + object.length - 1;
      next = edit(object.offset + 1, close - object.offset - 1, eol + indent + property + eol + outer);
    } else {
      // After the last property, its comma and a comment on the same line; siblings stay untouched.
      const end = last.offset + last.length;
      const tail = /^[ \t]*(,)?[ \t]*(\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/)?/.exec(source.slice(end))!;
      const at = end + tail[0].length;
      next = tail[1]
        ? edit(at, 0, eol + indent + property + ",")
        : edit(end, at - end, "," + source.slice(end, at) + eol + indent + property);
    }
  }
  if (!isDeepStrictEqual(parse(next, [], { allowTrailingComma: true }), {
    ...(root as Record<string, unknown>),
    [entry.key]: { ...(current as Record<string, unknown> | undefined), [PROVIDER]: entry.value },
  })) throw new ConfigFileError(path, "no pude agregar el proveedor sin cambiar otras partes");
  return next.endsWith("\n") ? next : next + eol;
}

/** OpenCode with Clabe402 as an OpenAI-compatible provider (Chat Completions), started on the catalog's model. */
export const opencode: AgentAdapter = {
  id: "opencode",
  name: "OpenCode",
  interface: "chat_completions",
  bin: "opencode",
  binEnv: "CLABE402_OPENCODE_BIN",
  docs: "https://opencode.ai/docs",
  install: (platform) => platform === "win32"
    ? ["npm install -g @opencode/cli"]
    : ["curl -fsSL https://opencode.ai/v2/install | bash", "npm install -g @opencode/cli"],
  configFiles: (env) => [join(opencodeDir(env), "opencode.jsonc"), join(opencodeDir(env), "opencode.json")],
  async prepare({ gateway, apiKey, model, args, env, version }, binPath) {
    const v1 = majorVersion(version) === 1;
    const { path, text } = await opencodeConfigFile(env);
    const next = upsertProvider(text, path, providerEntry(gateway, model, v1));
    const change = await updateFile(path, next, text);
    const selected = `${PROVIDER}/${model.id}`;
    return {
      changes: [change],
      launch: {
        bin: binPath,
        // OpenCode 2: `mini --standalone` runs a private server that gets this environment; `--model` picks Clabe402.
        args: v1 ? ["--model", selected, ...args] : ["mini", "--standalone", "--model", selected, ...args],
        env: { ...env, CLABE402_API_KEY: apiKey },
      },
    };
  },
};
