import { readFileSync } from "node:fs";

/** The package version, read from package.json next to dist/ (works installed from npm or in the monorepo). */
export const VERSION: string = (() => {
  try {
    return (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version?: string }).version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
})();
