import type { Settings } from "./config.js";

const levels = { debug: 0, info: 1, warn: 2, error: 3 } as const;

export function createLogger(s: Settings) {
  const min = levels[s.LOG_LEVEL];
  const log = (level: keyof typeof levels, msg: string, extra?: Record<string, unknown>) => {
    if (levels[level] < min) return;
    const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...extra });
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line);
  };
  return {
    debug: (msg: string, extra?: Record<string, unknown>) => log("debug", msg, extra),
    info: (msg: string, extra?: Record<string, unknown>) => log("info", msg, extra),
    warn: (msg: string, extra?: Record<string, unknown>) => log("warn", msg, extra),
    error: (msg: string, extra?: Record<string, unknown>) => log("error", msg, extra),
  };
}

export type Logger = ReturnType<typeof createLogger>;