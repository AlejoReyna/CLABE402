import { randomBytes } from "node:crypto";
import { chmod, copyFile, mkdir, open, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

/** Reads a file, or undefined when it does not exist. Any other error (permissions) is thrown. */
export async function readIfExists(path: string) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function stamp(now = new Date()) {
  return now.toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

/** Copies a file next to itself as <file>.clabe402-backup-<date> before Clabe402 changes it. */
export async function backup(path: string) {
  const target = `${path}.clabe402-backup-${stamp()}`;
  await copyFile(path, target);
  return target;
}

/**
 * Writes through a temporary file in the same folder and renames it over the target, so a crash or a full
 * disk never leaves a half-written config. Keeps the original file's permissions when it existed.
 */
export async function atomicWrite(path: string, content: string, mode?: number) {
  await mkdir(dirname(path), { recursive: true });
  const previousMode = await stat(path).then((s) => s.mode & 0o777, () => undefined);
  const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
  const handle = await open(temp, "wx", mode ?? previousMode ?? 0o644);
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    if (mode ?? previousMode) await chmod(temp, mode ?? previousMode!);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

export type FileChange = { path: string; changed: boolean; backup?: string };

/**
 * Idempotent update of a config file: writes only when the content changes, and backs the previous one up
 * first. Returns what happened so the CLI can tell the user.
 */
export async function updateFile(path: string, next: string, previous: string | undefined, mode?: number): Promise<FileChange> {
  if (previous === next) return { path, changed: false };
  const saved = previous === undefined ? undefined : await backup(path);
  await atomicWrite(path, next, mode);
  return { path, changed: true, ...(saved ? { backup: saved } : {}) };
}
