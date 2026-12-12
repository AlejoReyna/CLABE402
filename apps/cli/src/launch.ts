import { spawn } from "node:child_process";
import { constants } from "node:os";
import { access, stat } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";

/** Finds an executable on PATH the way the shell would (PATHEXT on Windows). Never runs it. */
export async function which(bin: string, env: NodeJS.ProcessEnv = process.env): Promise<string | undefined> {
  const windows = process.platform === "win32";
  const exts = windows ? ["", ...(env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean)] : [""];
  const candidates = isAbsolute(bin) || bin.includes("/") || (windows && bin.includes("\\"))
    ? exts.map((ext) => bin + ext)
    : (env.PATH ?? env.Path ?? "").split(delimiter).filter(Boolean).flatMap((dir) => exts.map((ext) => join(dir, bin + ext)));
  for (const candidate of candidates) {
    try {
      if (!(await stat(candidate)).isFile()) continue;
      if (!windows) await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Not here.
    }
  }
  return undefined;
}

/** cmd.exe quoting for .cmd/.bat shims (npm installs agents that way on Windows). */
function cmdQuote(arg: string) {
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
  return quoted.replace(/[()%!^"<>&|]/g, "^$&");
}

export type Launch = { bin: string; args: string[]; env: NodeJS.ProcessEnv; cwd?: string };

/**
 * Runs the agent in the same terminal: it inherits stdin/stdout/stderr and the current folder. Ctrl+C goes to
 * the agent (the terminal sends it to both; this process waits for the agent to decide), other signals are
 * forwarded, and the agent's exit code becomes ours. Resolves with the code to exit with.
 */
export function run({ bin, args, env, cwd }: Launch): Promise<number> {
  const shim = process.platform === "win32" && /\.(cmd|bat)$/i.test(bin);
  const child = shim
    ? spawn(env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${[bin, ...args].map(cmdQuote).join(" ")}"`],
      { stdio: "inherit", env, cwd, windowsVerbatimArguments: true })
    : spawn(bin, args, { stdio: "inherit", env, cwd });
  const ignore = () => undefined;
  const forward = (signal: NodeJS.Signals) => () => { child.kill(signal); };
  const handlers = [["SIGINT", ignore], ["SIGTERM", forward("SIGTERM")], ["SIGHUP", forward("SIGHUP")]] as const;
  for (const [signal, handler] of handlers) process.on(signal, handler);
  return new Promise<number>((resolve, reject) => {
    child.on("error", (error) => {
      for (const [signal, handler] of handlers) process.off(signal, handler);
      reject(error);
    });
    child.on("exit", (code, signal) => {
      for (const [name, handler] of handlers) process.off(name, handler);
      resolve(code ?? (signal ? 128 + (constants.signals[signal] ?? 1) : 1));
    });
  });
}
