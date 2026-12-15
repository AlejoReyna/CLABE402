import { createInterface } from "node:readline";

/**
 * Terminal helpers with no dependencies: colors that respect NO_COLOR and pipes, a hidden prompt for secrets
 * and an arrow-key menu that falls back to numbered choices when the terminal is not interactive.
 */
export const tty = Boolean(process.stdout.isTTY);
export const interactive = () => Boolean(process.stdin.isTTY && process.stdout.isTTY) && !process.env.CLABE402_NO_TTY;
const colors = () => tty && !process.env.NO_COLOR && process.env.TERM !== "dumb";
const paint = (code: string) => (text: string) => colors() ? `\x1b[${code}m${text}\x1b[0m` : text;
export const gold = paint("33");
export const green = paint("32");
export const dim = paint("2");
export const red = paint("31");
export const bold = paint("1");

export const say = (line = "") => process.stdout.write(line + "\n");
export const warn = (line: string) => process.stderr.write(line + "\n");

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
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
export const money = (value: string) => "$" + Number(value).toFixed(2);

/** One status line that redraws in a terminal and prints sparse lines when piped (e.g. inside Codex `!`). */
export function ticker() {
  let lastPrinted = 0;
  let lastText = "";
  return {
    update(text: string) {
      if (tty) {
        process.stdout.write("\r\x1b[2K" + text);
      } else if (text.replace(/\d+:\d\d/g, "") !== lastText.replace(/\d+:\d\d/g, "") || Date.now() - lastPrinted > 20_000) {
        say(text);
        lastPrinted = Date.now();
      }
      lastText = text;
    },
    done(text: string) {
      if (tty) process.stdout.write("\r\x1b[2K");
      say(text);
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

/** Reads a visible answer (a phone number, a model id). */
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
  return index;
}

export type Choice<T extends string> = { value: T; label: string; hint?: string; gapBefore?: boolean };

/**
 * Arrow keys (or a number) + Enter. Ctrl+C or Esc cancels. Without a terminal it stops with a hint instead.
 * Draws only the list: no banners, no full-screen redraws.
 */
export async function select<T extends string>(title: string, choices: Choice<T>[]): Promise<T> {
  if (!interactive()) {
    fail(`${title.replace(/[¿?]/g, "")}: hace falta una terminal interactiva. ${nonInteractiveHint}`, 2);
  }
  const input = process.stdin;
  let index = 0;
  const lines = () => choices.flatMap((choice, i) => [
    ...(choice.gapBefore ? [""] : []),
    (i === index ? gold("› ") + bold(choice.label) : "  " + choice.label) + (choice.hint ? dim("  " + choice.hint) : ""),
  ]);
  let drawn = 0;
  const draw = () => {
    if (drawn) process.stdout.write(`\x1b[${drawn}A`);
    const out = lines();
    for (const line of out) process.stdout.write("\r\x1b[2K" + line + "\n");
    drawn = out.length;
  };
  // Raw mode before the prompt: otherwise Ctrl+C is still a signal, the process dies
  // before the menu handles the key, and CI records a signal death instead of exit 130.
  const wasRaw = Boolean(input.isRaw);
  input.setRawMode(true);
  input.resume();
  let onSigint = () => {};
  try {
    return await new Promise<T>((resolve, reject) => {
      let settled = false;
      const finish = (action: "cancel" | "enter") => {
        if (settled) return;
        settled = true;
        input.off("data", onData);
        process.off("SIGINT", onSigint);
        if (action === "cancel") reject(new Exit("Cancelado.", 130));
        else resolve(choices[index]!.value);
      };
      const onData = (data: Buffer) => {
        const action = menuKey(data.toString("utf8"), index, choices.length);
        if (action === "cancel" || action === "enter") finish(action);
        else if (action !== index) {
          index = action;
          draw();
        }
      };
      onSigint = () => finish("cancel");
      process.on("SIGINT", onSigint);
      input.on("data", onData);
      say(title);
      process.stdout.write("\x1b[?25l");
      draw();
    });
  } finally {
    process.off("SIGINT", onSigint);
    input.setRawMode(wasRaw);
    input.pause();
    process.stdout.write("\x1b[?25h");
  }
}

/** Yes/no question; without a terminal it never waits and takes the default. */
export async function confirm(question: string, fallback = true) {
  if (!interactive()) return fallback;
  const answer = (await ask(`${question} ${fallback ? "[S/n]" : "[s/N]"} `)).toLowerCase();
  if (!answer) return fallback;
  return ["s", "si", "sí", "y", "yes"].includes(answer);
}
