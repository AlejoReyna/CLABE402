/** Command-line parsing, kept apart from main.ts so tests can import it without running the CLI. */
const valueFlags = new Set(["url", "voucher", "correo", "email", "phone", "push", "modelo", "model", "ventana", "mensaje", "usar"]);

export function parseArgs(argv: string[]) {
  const flags = new Map<string, string | true>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split("=", 2) as [string, string | undefined];
      const next = argv[i + 1];
      if (inline !== undefined) flags.set(name, inline);
      else if (next !== undefined && !next.startsWith("-") && valueFlags.has(name)) flags.set(name, argv[++i]!);
      else flags.set(name, true);
    } else positional.push(arg);
  }
  return { flags, positional };
}

/**
 * Arguments after the agent's name: Clabe402 takes --modelo/--model ID and --sin-esperar, everything else
 * (and anything after `--`) goes to the agent untouched, in order.
 */
export function splitAgentArgs(argv: string[]) {
  const passthrough: string[] = [];
  let model: string | undefined;
  let noWait = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") {
      passthrough.push(...argv.slice(i + 1));
      break;
    }
    const inline = /^--(modelo|model)=(.+)$/.exec(arg);
    if (inline) model = inline[2];
    else if ((arg === "--modelo" || arg === "--model") && argv[i + 1] !== undefined) model = argv[++i];
    else if (arg === "--sin-esperar") noWait = true;
    else passthrough.push(arg);
  }
  return { model, noWait, passthrough };
}

