import { chmodSync, lstatSync, mkdirSync, type Stats } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";

/** The stat of a regular file, or null if it is missing, unreadable, a symlink or something else. */
export async function regularFileStat(path: string): Promise<Stats | null> {
  const stat = await lstat(path).catch(() => null);
  return stat?.isFile() ? stat : null;
}

/** The same for a directory. */
export async function regularDirStat(path: string): Promise<Stats | null> {
  const stat = await lstat(path).catch(() => null);
  return stat?.isDirectory() ? stat : null;
}

/** The real path of a regular file, or null if it is a symlink or its real path is outside `rootDir`. */
export async function verifyRegularFileInside(path: string, rootDir: string): Promise<string | null> {
  if (!(await regularFileStat(path))) return null;
  try {
    const [realFile, realRoot] = await Promise.all([realpath(path), realpath(rootDir)]);
    return realFile.startsWith(realRoot + sep) ? realFile : null;
  } catch {
    return null;
  }
}

/** The sorted names in a directory. An unreadable directory has none. */
export async function listDir(path: string): Promise<string[]> {
  return (await readdir(path).catch(() => [])).sort();
}

export function rejectSymlink(path: string): void {
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error(`Refusing symlink at ${path}`);
  }
}

/** Creates a directory that only the user can read. It refuses a symlink. */
export function ensurePrivateDir(path: string): void {
  rejectSymlink(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  rejectSymlink(path);
  chmodSync(path, 0o700);
}

/** Assets are stored by content, so epics can share a file. */
export function assetFilePath(assetsDir: string, name: string, sha256: string): string {
  return join(assetsDir, `${sha256}${name.slice(name.lastIndexOf("."))}`);
}

/** An unsigned decimal integer from `min` to `max`, or null for any other text. */
export function parseBoundedInt(raw: string, min: number, max: number, maxDigits = 15): number | null {
  if (!/^\d+$/.test(raw) || raw.length > maxDigits) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}
