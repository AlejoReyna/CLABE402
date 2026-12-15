import { createInterface } from "node:readline";

/**
 * Terminal UI primitives ("Obsidiana y Plata Acuñada") with zero external dependencies.
 * - Truecolor (COLORTERM=truecolor|24bit) with automatic 256-color fallback.
 * - Strict NO_COLOR and non-TTY / pipe degradation (zero ANSI escape codes).
 * - Fixed 72-column layout (fits 74-80 col terminals) without alternate screen buffer.
 */
export const WIDTH = 72;
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

export const tty = Boolean(process.stdout.isTTY);
export const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CLABE402_NO_TTY;

/** Dynamic usable width (columns - 4 margin) for full-screen responsive layout. */
export const termCols = () => Math.max(60, (process.stdout.columns || 80) - 4);
export const termRows = () => Math.max(16, process.stdout.rows || 24);

export type ColorMode = "truecolor" | "256" | "none";
export function colorMode(): ColorMode {
  if (!tty || process.env.NO_COLOR || process.env.TERM === "dumb") return "none";
  const ct = process.env.COLORTERM ?? "";
  return /^(truecolor|24bit)$/i.test(ct) ? "truecolor" : "256";
}

function fg(r: number, g: number, b: number, c256: number) {
  return (text: string) => {
    const m = colorMode();
    if (m === "none") return text;
    if (m === "truecolor") return `\x1b[38;2;${r};${g};${b}m${text}\x1b[0m`;
    return `\x1b[38;5;${c256}m${text}\x1b[0m`;
  };
}

function bg(r: number, g: number, b: number, c256: number) {
  return (text: string) => {
    const m = colorMode();
    if (m === "none") return text;
    if (m === "truecolor") return `\x1b[48;2;${r};${g};${b}m${text}\x1b[0m`;
    return `\x1b[48;5;${c256}m${text}\x1b[0m`;
  };
}

function style(code: string) {
  return (text: string) => colorMode() === "none" ? text : `\x1b[${code}m${text}\x1b[0m`;
}

// Obsidiana y Plata Acuñada palette
export const silver = fg(232, 236, 242, 254);
export const mist = fg(168, 176, 189, 248);
export const slate = fg(98, 106, 120, 242);
export const amber = fg(217, 169, 78, 179);
export const emerald = fg(74, 210, 149, 78);
export const crimson = fg(224, 96, 104, 167);
function bgCode(r: number, g: number, b: number, c256: number) {
  const m = colorMode();
  if (m === "none") return "";
  return m === "truecolor" ? `\x1b[48;2;${r};${g};${b}m` : `\x1b[48;5;${c256}m`;
}

/** Paints a full row with the `surface` background, re-applying bg after inner ANSI resets. */
export function surfaceRow(text: string, width = termCols() + 2) {
  const padded = padVis(text, width);
  const code = bgCode(30, 34, 42, 235);
  if (!code) return padded;
  return code + padded.replace(/\x1b\[0m/g, `\x1b[0m${code}`) + "\x1b[0m";
}
export const surface = bg(30, 34, 42, 235);
export const bold = style("1");
export const underline = style("4");

// Backwards-compatible aliases used across existing modules
export const gold = amber;
export const green = emerald;
export const dim = slate;
export const red = crimson;

// Strip ANSI escape codes for exact visible column alignment
const ANSI_RE = /\x1b\[[0-9;]*m/g;
export const stripAnsi = (text: string) => text.replace(ANSI_RE, "");
export const visLen = (text: string) => [...stripAnsi(text)].length;
export const padVis = (text: string, width: number) => text + " ".repeat(Math.max(0, width - visLen(text)));
export const truncVis = (text: string, max: number) => {
  const plain = stripAnsi(text);
  const chars = [...plain];
  return chars.length <= max ? text : chars.slice(0, Math.max(0, max - 1)).join("") + "…";
};

export const say = (line = "") => process.stdout.write(line + "\n");
export const warn = (line: string) => process.stderr.write(line + "\n");

/** Updates the terminal window/tab title via OSC 0 (no-op when piped). */
export function setTerminalTitle(title: string) {
  if (!tty) return;
  process.stdout.write(`\x1b]0;${title.replace(/[\x00-\x1f\x7f]/g, "")}\x07`);
}

/** Thrown to stop the program with a message and an exit code, so callers can clean up first. */
export class Exit extends Error {
  constructor(message: string, readonly code = 1) {
    super(message);
  }
}
export const fail = (message: string, code = 1): never => {
  throw new Exit(message, code);
};

export const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
export const money = (value: string | number) => "$" + Number(value).toFixed(2);

/** Horizontal slate divider aligned with 2-space left margin. */
export const rule = (width = termCols()) => `  ${slate("─".repeat(width))}`;

/** Subscreen breadcrumb: `◈ CLABE 402  ›  <section>` + divider. */
export function breadcrumb(section: string, extra?: string, width = termCols()) {
  return [
    `  ${amber("◈")} ${bold(silver("CLABE 402"))}  ${slate("›")}  ${mist(section)}${extra ? " " + extra : ""}`,
    rule(width),
  ].join("\n");
}

/** Compact 7-row Plata Acuñada eagle emblem scaled from ultra-hd-aguila.txt. */
const EAGLE_LOGO = [
  "   ⣤⠤⢴⣿⣿⣿⣯     ",
  "   ⡎⠓⣺⣼⣿⣿⣿⣇    ",
  "   ⢣⣾⣿⣿⣿⣿⣿⣿    ",
  "  ⣰⣿⣿⣿⣿⣿⣿⣿⠟   ",
  " ⣰⣿⣿⣿⣿⣿⣿⡿⠁    ",
  "⠰⢿⣿⣿⣿⢿⣿⠻⣇     ",
  "⣠⣿⡿⠿⠃⠐⠚⠓⠚⠒⠂  ",
] as const;

/** Variación A · Minimal full-width header with Plata Acuñada Braille eagle emblem. */
export function renderHeaderMinimal(opts: {
  version: string;
  handle?: string;
  balanceMxn?: string;
  modelName?: string;
  gpuLabel?: string;
  /** Key that opens the model picker, shown next to the model ("m para cambiar"). */
  modelKey?: string;
  /** One line under the status, e.g. what the last action did. */
  notice?: string;
  /** Short terminals: no emblem, just the title, status and model lines. */
  compact?: boolean;
  cwd?: string;
  width?: number;
}): string[] {
  const w = opts.width ?? termCols();
  const statusBody = opts.handle
    ? `${mist("@" + opts.handle)}  ${slate("·")}  ${mist("Saldo")} ${bold(emerald(money(opts.balanceMxn ?? "0") + " MXN"))}`
    : `${slate("○")} ${mist("Sin sesión activa")}  ${slate("·")}  ${amber("Inicia sesión en tu navegador")}`;
  const modelLine = opts.modelName
    ? `${mist("Modelo")} ${bold(silver(opts.modelName))}${opts.gpuLabel ? " " + slate(`(${opts.gpuLabel})`) : ""}`
      + (opts.modelKey ? `  ${slate("·")}  ${amber(opts.modelKey)} ${mist("para cambiar")}` : "")
    : "";

  if (opts.compact) {
    return [
      `  ${amber("◈")} ${bold(silver("CLABE 402"))}  ${slate("v" + opts.version)}  ${slate("·")}  ${statusBody}`,
      ...(modelLine ? [`  ${modelLine}`] : []),
      ...(opts.notice ? [`  ${opts.notice}`] : []),
      rule(w),
    ];
  }

  const rightLines: string[] = [
    "",
    `${bold(silver("CLABE 402"))}  ${slate("v" + opts.version)}`,
    mist("Inferencia IA en MXN para tus agentes de código"),
    "",
    statusBody,
    modelLine,
    opts.cwd ? slate(truncVis(opts.cwd, Math.max(20, w - 20))) : "",
  ];

  const headerRows = EAGLE_LOGO.map((art, i) => {
    const right = rightLines[i] ?? "";
    return right ? `  ${silver(art)}  ${right}` : `  ${silver(art)}`;
  });

  return [...headerRows, ...(opts.notice ? ["", `  ${opts.notice}`] : []), "", rule(w)];
}

/** Rounded Unicode box (`╭─ title ──╮` ... `╰──╯`), 72 cols total (70 inner). */
export function box(title: string, bodyLines: string[], innerWidth = WIDTH - 2): string[] {
  const topTitle = title ? `─ ${bold(silver(title))} ` : "─";
  const topFill = Math.max(1, innerWidth - visLen(topTitle));
  const top = `  ${slate("╭")}${slate("─")}${title ? ` ${bold(silver(title))} ` : ""}${slate("─".repeat(topFill) + "╮")}`;
  const rows = bodyLines.map((line) => `  ${slate("│")}${padVis(line, innerWidth)}${slate("│")}`);
  const bottom = `  ${slate("╰" + "─".repeat(innerWidth) + "╯")}`;
  return [top, ...rows, bottom];
}

/** 24-block progress bar in amber / slate. */
export function progressBar(pct: number, width = 24) {
  const clamped = Math.max(0, Math.min(100, pct));
  const filled = Math.round((clamped / 100) * width);
  return amber("█".repeat(filled)) + slate("░".repeat(width - filled));
}

/** Clears `count` previously printed terminal lines relative to the cursor (no alternate screen buffer). */
export function clearLines(count: number) {
  if (!tty || count <= 0) return;
  process.stdout.write(`\x1b[${count}A`);
  for (let i = 0; i < count; i++) process.stdout.write("\r\x1b[2K\n");
  process.stdout.write(`\x1b[${count}A`);
}

/** Multi-line live block that redraws in-place in TTY and prints sparse plain lines when piped. */
export function liveBlock() {
  let drawn = 0;
  let lastPlain = "";
  let lastPrinted = 0;
  return {
    update(lines: string[], pipeLine?: string) {
      if (tty) {
        const flat = lines.flatMap((l) => l.split("\n"));
        if (drawn) process.stdout.write(`\x1b[${drawn}A`);
        for (const line of flat) process.stdout.write("\r\x1b[2K" + line + "\n");
        if (drawn > flat.length) {
          for (let i = flat.length; i < drawn; i++) process.stdout.write("\r\x1b[2K\n");
          process.stdout.write(`\x1b[${drawn - flat.length}A`);
        }
        drawn = flat.length;
      } else if (pipeLine) {
        const key = pipeLine.replace(/\d+:\d\d/g, "");
        if (key !== lastPlain || Date.now() - lastPrinted > 20_000) {
          say(pipeLine);
          lastPlain = key;
          lastPrinted = Date.now();
        }
      }
    },
    clear() {
      clearLines(drawn);
      drawn = 0;
    },
    done(finalLines: string | string[]) {
      const list = Array.isArray(finalLines) ? finalLines : [finalLines];
      if (tty) {
        clearLines(drawn);
        drawn = 0;
      }
      for (const line of list) say(line);
    },
  };
}

/** One status line that redraws in a terminal and prints sparse lines when piped (e.g. inside Codex `!`). */
export function ticker() {
  let lastPrinted = 0;
  let lastText = "";
  return {
    update(text: string) {
      if (tty) {
        process.stdout.write("\r\x1b[2K" + text);
      } else if (text.replace(/\d+:\d\d/g, "") !== lastText.replace(/\d+:\d\d/g, "") || Date.now() - lastPrinted > 20_000) {
        say(stripAnsi(text));
        lastPrinted = Date.now();
      }
      lastText = text;
    },
    done(text: string) {
      if (tty) process.stdout.write("\r\x1b[2K");
      say(tty ? text : stripAnsi(text));
    },
  };
}

let stdinLines: string[] | undefined;
/** Without a terminal, answers come one per line from stdin (scripts and tests). */
async function pipedLine() {
  if (!stdinLines) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    stdinLines = Buffer.concat(chunks).toString("utf8").split(/\r?\n/);
  }
  return stdinLines.length ? stdinLines.shift()!.trim() : "";
}

/** Reads a secret without echoing it. It never goes to argv, the shell history or the output. */
export async function readSecret(prompt: string) {
  if (!process.stdin.isTTY) return pipedLine();
  process.stdout.write(prompt);
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => undefined;
  const cancelled = new Promise<never>((_, reject) => rl.once("SIGINT", () => reject(new Exit("Cancelado.", 130))));
  try {
    return (await Promise.race([new Promise<string>((resolve) => rl.question("", resolve)), cancelled])).trim();
  } finally {
    rl.close();
    say();
  }
}

/** Reads a visible answer (a phone number, a model id, an email or OTP). */
export async function ask(prompt: string) {
  if (!process.stdin.isTTY) return pipedLine();
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const cancelled = new Promise<never>((_, reject) => rl.once("SIGINT", () => reject(new Exit("Cancelado.", 130))));
  try {
    return (await Promise.race([new Promise<string>((resolve) => rl.question(prompt, resolve)), cancelled])).trim();
  } finally {
    rl.close();
  }
}

export const nonInteractiveHint =
  "Sin terminal, usa el comando directo (por ejemplo `clabe402 codex`) con una sesión guardada o CLABE402_API_KEY.";

/** What a key does in the menu: a new highlighted index, Enter or cancel (Ctrl+C, Esc). Pure, for tests. */
export function menuKey(key: string, index: number, count: number): number | "enter" | "cancel" {
  if (key === "\x03" || key === "\x1b") return "cancel";
  if (key === "\r" || key === "\n") return "enter";
  if (key === "\x1b[A" || key === "k") return (index - 1 + count) % count;
  if (key === "\x1b[B" || key === "j") return (index + 1) % count;
  if (/^[1-9]$/.test(key) && Number(key) <= count) return Number(key) - 1;
  if (key === "0" && count >= 10) return 9;
  return index;
}

export type Choice<T extends string> = {
  value: T;
  label: string;
  hint?: string;
  right?: string;
  section?: string;
  gapBefore?: boolean;
};

export type SelectOptions<T extends string = string, K extends string = never> = {
  /** Row highlighted when the menu opens. */
  initial?: number;
  /** Shared with the caller: where the highlight starts and where it was left (to reopen the menu there). */
  cursor?: { index: number };
  /** Extra keys (e.g. "m", "?") that close the menu and return their value instead of a row's. */
  keys?: Record<string, K>;
  /** The command that does what the highlighted row does, shown above the footer. */
  command?: (value: T) => string | undefined;
  /** Number each row (1..N) and align labels to this column width. */
  labelWidth?: number;
  numbered?: boolean;
  footer?: string;
  footerRight?: string;
  /** Clear the entire rendered block (including `headerLines`) on selection before handing off TTY. */
  clearOnSelect?: boolean;
  /** Render in full-screen alternate buffer (`\x1b[?1049h`) with bottom-pinned footer and resize support. */
  fullScreen?: boolean;
  /** Optional header lines (or dynamic builder receiving current width). */
  headerLines?: string[] | ((width: number, height: number) => string[]);
};

/**
 * Arrow keys (or j/k or 1-9) + Enter. Ctrl+C or Esc cancels.
 * In `fullScreen` mode, uses the alternate screen buffer and restores the native terminal cleanly on exit.
 */
export async function select<T extends string, K extends string = never>(
  title: string, choices: Choice<T>[], opts: SelectOptions<T, K> = {},
): Promise<T | K> {
  if (!interactive()) {
    fail(`${title.replace(/[¿?]/g, "")}: hace falta una terminal interactiva. ${nonInteractiveHint}`, 2);
  }
  const input = process.stdin;
  let index = Math.min(Math.max(0, opts.cursor?.index ?? opts.initial ?? 0), choices.length - 1);
  const labelWidth = opts.labelWidth ?? Math.max(...choices.map((c) => visLen(c.label))) + 2;
  const numbered = opts.numbered ?? true;
  const full = Boolean(opts.fullScreen);

  const buildRows = (w: number) => {
    const out: string[] = [];
    choices.forEach((choice, i) => {
      if (choice.section) {
        if (i > 0) out.push("");
        out.push(`  ${bold(slate(choice.section))}`);
      } else if (choice.gapBefore) {
        out.push("");
      }
      const active = i === index;
      const cursor = active ? bold(amber("›")) : " ";
      const num = numbered ? (active ? bold(silver(String(i + 1))) : slate(String(i + 1))) + "  " : "";
      const name = active ? bold(silver(padVis(choice.label, labelWidth))) : mist(padVis(choice.label, labelWidth));
      const tail = choice.right ?? (choice.hint ? slate(choice.hint) : "");
      const row = `  ${cursor} ${num}${name}${tail}`;
      out.push(active ? surfaceRow(row, w + 2) : row);
    });
    return out;
  };

  const buildFooter = (w: number) => {
    const command = opts.command?.(choices[index]!.value);
    const commandLine = opts.command ? [command ? `  ${slate("$")} ${silver(truncVis(command, w - 2))}` : ""] : [];
    if (!opts.footer) return commandLine.length ? [rule(w), ...commandLine] : [];
    const left = slate(opts.footer);
    // The brand on the right goes first when the line does not fit.
    const right = opts.footerRight && visLen(left) + visLen(opts.footerRight) + 2 <= w ? slate(opts.footerRight) : "";
    const gap = right ? Math.max(2, w - visLen(left) - visLen(right)) : 0;
    return [...commandLine, rule(w), right ? `  ${left}${" ".repeat(gap)}${right}` : `  ${left}`];
  };

  let drawn = 0;
  let headerCount = 0;

  const drawFull = () => {
    const w = termCols();
    const h = termRows();
    const hdr = typeof opts.headerLines === "function" ? opts.headerLines(w, h) : (opts.headerLines ?? []);
    const top: string[] = ["", ...hdr];
    if (title) top.push(`  ${bold(silver(title))}`, "");
    const body = buildRows(w);
    const foot = buildFooter(w);
    const content = [...top, ...body];
    const spacerCount = Math.max(1, h - content.length - foot.length - 1);
    const frame = [...content, ...Array<string>(spacerCount).fill(""), ...foot];
    process.stdout.write("\x1b[H\x1b[2J" + frame.join("\n"));
  };

  const drawInline = () => {
    const w = WIDTH;
    const out = [...buildRows(w), ...(opts.footer ? ["", ...buildFooter(w)] : [])];
    if (drawn) process.stdout.write(`\x1b[${drawn}A`);
    for (const line of out) process.stdout.write("\r\x1b[2K" + line + "\n");
    drawn = out.length;
  };
  // Raw mode before the prompt: otherwise Ctrl+C is still a signal, the process dies
  // before the menu handles the key, and CI records a signal death instead of exit 130.
  const onResize = () => { if (full) drawFull(); };
  process.stdout.on("resize", onResize);
  const wasRaw = Boolean(input.isRaw);
  input.setRawMode(true);
  input.resume();
  let onSigint = () => {};
  try {
    const picked = await new Promise<T | K>((resolve, reject) => {
      let settled = false;
      const finish = (action: "cancel" | "enter" | { key: K }) => {
        if (settled) return;
        settled = true;
        input.off("data", onData);
        process.off("SIGINT", onSigint);
        if (action === "cancel") reject(new Exit("Cancelado.", 130));
        else if (action === "enter") resolve(choices[index]!.value);
        else resolve(action.key);
      };
      const onData = (data: Buffer) => {
        const text = data.toString("utf8");
        const extra = opts.keys && Object.hasOwn(opts.keys, text) ? opts.keys[text] : undefined;
        if (extra !== undefined) return finish({ key: extra });
        const action = menuKey(text, index, choices.length);
        if (action === "cancel" || action === "enter") finish(action);
        else if (action !== index) {
          index = action;
          if (opts.cursor) opts.cursor.index = index;
          if (full) drawFull(); else drawInline();
        }
      };
      onSigint = () => finish("cancel");
      process.on("SIGINT", onSigint);
      input.on("data", onData);
      if (full) {
        process.stdout.write("\x1b[?1049h\x1b[?25l");
        drawFull();
      } else {
        const hdr = typeof opts.headerLines === "function" ? opts.headerLines(WIDTH, termRows()) : (opts.headerLines ?? []);
        headerCount = hdr.length + (title ? 2 : 0);
        for (const line of hdr) say(line);
        if (title) {
          say(`  ${bold(silver(title))}`);
          say();
        }
        process.stdout.write("\x1b[?25l");
        drawInline();
      }
    });
    if (!full && opts.clearOnSelect) clearLines(drawn + headerCount);
    return picked;
  } finally {
    process.stdout.off("resize", onResize);
    process.off("SIGINT", onSigint);
    input.setRawMode(wasRaw);
    input.pause();
    process.stdout.write(full ? "\x1b[?25h\x1b[?1049l" : "\x1b[?25h");
  }
}

/** What a key does on a text screen: scroll by some lines, or close it. Pure, for tests. */
export function screenKey(key: string, page: number): number | "close" | "cancel" {
  if (key === "\x03") return "cancel";
  if (key === "\x1b[A" || key === "k") return -1;
  if (key === "\x1b[B" || key === "j") return 1;
  if (key === "\x1b[5~") return -page;
  if (key === "\x1b[6~" || key === " ") return page;
  return "close";
}

/**
 * A full screen of text (e.g. every command): ↑/↓ scroll when it is taller than the terminal, any other key
 * closes it, Ctrl+C cancels. Without a terminal it just prints the lines.
 */
export async function showScreen(lines: string[], footer = "Cualquier tecla para volver") {
  const all = lines.flatMap((line) => line.split("\n"));
  if (!interactive()) {
    for (const line of all) say(stripAnsi(line));
    return;
  }
  const input = process.stdin;
  let top = 0;
  const view = () => Math.max(4, termRows() - 4);
  const draw = () => {
    const w = termCols();
    const height = view();
    top = Math.max(0, Math.min(top, all.length - height));
    const more = all.length > height;
    const body = ["", ...all.slice(top, top + height).map((line) => truncVis(line, w + 2))];
    const hint = more ? `↑/↓ desplazar (${top + 1}-${Math.min(all.length, top + height)} de ${all.length})  ·  ${footer}` : footer;
    const foot = [rule(w), `  ${slate(hint)}`];
    const spacer = Math.max(0, termRows() - body.length - foot.length - 1);
    process.stdout.write("\x1b[H\x1b[2J" + [...body, ...Array<string>(spacer).fill(""), ...foot].join("\n"));
  };
  const wasRaw = Boolean(input.isRaw);
  process.stdout.on("resize", draw);
  input.setRawMode(true);
  input.resume();
  process.stdout.write("\x1b[?1049h\x1b[?25l");
  draw();
  let onData = (_data: Buffer) => {};
  try {
    await new Promise<void>((resolve, reject) => {
      onData = (data: Buffer) => {
        const action = screenKey(data.toString("utf8"), view() - 1);
        if (action === "cancel") reject(new Exit("Cancelado.", 130));
        else if (action === "close") resolve();
        else {
          top += action;
          draw();
        }
      };
      input.on("data", onData);
    });
  } finally {
    input.off("data", onData);
    process.stdout.off("resize", draw);
    input.setRawMode(wasRaw);
    input.pause();
    process.stdout.write("\x1b[?25h\x1b[?1049l");
  }
}

/**
 * Interactive CoDi top-up selector: ←/→ (or h/l) picks amount chip ($10 / $20 / $50 / Otro),
 * ↑/↓ (or j/k or 1/2) picks Push vs QR, Enter confirms, Esc/Ctrl+C cancels.
 */
export async function selectCodiCharge(opts: {
  allowCent?: boolean;
  defaultAmount?: number;
  defaultMethod?: "push" | "qr";
} = {}): Promise<{ amount: number | "otro"; method: "push" | "qr" }> {
  if (!interactive()) fail("Recargar saldo: hace falta una terminal interactiva.", 2);
  const amounts: (number | "otro")[] = opts.allowCent ? [10, 20, 50, 0.01, "otro"] : [10, 20, 50, "otro"];
  let amtIdx = Math.max(0, amounts.indexOf(opts.defaultAmount ?? 20));
  let method: "push" | "qr" = opts.defaultMethod ?? "push";

  const lines = () => {
    const chips = amounts.map((v, i) => {
      const active = i === amtIdx;
      const text = v === "otro" ? "[ Otro ]" : v === 0.01 ? "[ $0.01 ]" : active ? `[ $${v} MXN ]` : `[ $${v} ]`;
      return active ? `${bold(amber("›"))} ${bold(silver(text))}` : `  ${slate(text)}`;
    }).join("   ");

    const m1 = method === "push";
    const row1 = `  ${m1 ? bold(amber("›")) : " "} ${m1 ? bold(silver("1")) : slate("1")}  ${m1 ? bold(silver(padVis("Notificación push al celular", 32))) : mist(padVis("Notificación push al celular", 32))}${slate("Llega directo a tu app bancaria")}`;
    const row2 = `  ${!m1 ? bold(amber("›")) : " "} ${!m1 ? bold(silver("2")) : slate("2")}  ${!m1 ? bold(silver(padVis("Código QR en terminal", 32))) : mist(padVis("Código QR en terminal", 32))}${slate("Escanea desde cualquier banco MX")}`;
    return [
      `  ${bold(silver("Elige un monto en MXN:"))}`,
      `    ${chips}`,
      "",
      `  ${bold(silver("Método de pago CoDi:"))}`,
      m1 ? surfaceRow(row1, termCols() + 2) : row1,
      !m1 ? surfaceRow(row2, termCols() + 2) : row2,
      "",
      rule(),
      `  ${slate("←/→ monto  ·  ↑/↓ método  ·  Enter generar cobro  ·  Esc volver")}`,
    ];
  };

  const input = process.stdin;
  let drawn = 0;
  const draw = () => {
    if (drawn) process.stdout.write(`\x1b[${drawn}A`);
    const out = lines();
    for (const line of out) process.stdout.write("\r\x1b[2K" + line + "\n");
    drawn = out.length;
  };

  process.stdout.write("\x1b[?25l");
  draw();
  const wasRaw = input.isRaw;
  input.setRawMode(true);
  input.resume();
  try {
    return await new Promise((resolve, reject) => {
      const onData = (data: Buffer) => {
        const key = data.toString("utf8");
        if (key === "\x03" || key === "\x1b") {
          input.off("data", onData);
          reject(new Exit("Cancelado.", 130));
          return;
        }
        if (key === "\r" || key === "\n") {
          input.off("data", onData);
          clearLines(drawn);
          resolve({ amount: amounts[amtIdx]!, method });
          return;
        }
        if (key === "\x1b[C" || key === "l") amtIdx = (amtIdx + 1) % amounts.length;
        else if (key === "\x1b[D" || key === "h") amtIdx = (amtIdx - 1 + amounts.length) % amounts.length;
        else if (key === "\x1b[A" || key === "\x1b[B" || key === "j" || key === "k") method = method === "push" ? "qr" : "push";
        else if (key === "1") method = "push";
        else if (key === "2") method = "qr";
        else return;
        draw();
      };
      input.on("data", onData);
    });
  } finally {
    input.setRawMode(wasRaw);
    input.pause();
    process.stdout.write("\x1b[?25h");
  }
}

/** Yes/no question; without a terminal it never waits and takes the default. */
export async function confirm(question: string, fallback = true) {
  if (!interactive()) return fallback;
  const answer = (await ask(`  ${mist(question)} ${slate(fallback ? "[S/n]" : "[s/N]")} `)).toLowerCase();
  if (!answer) return fallback;
  return ["s", "si", "sí", "y", "yes"].includes(answer);
}
