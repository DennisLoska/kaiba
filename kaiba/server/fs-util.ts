import { chmodSync, lstatSync, mkdirSync, type Stats } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { parse, type Schema } from "../src/shared/schemas.ts";

/** Far more than a quota ledger or a `PROVIDERS.md` needs. */
export const MAX_HARNESS_FILE_BYTES = 256 * 1024;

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

/**
 * The stat of the regular file that a quota ledger path leads to, as the hosts can share one ledger
 * through symlinks. The file has to have the name of a ledger, so a link cannot expose another file.
 */
export async function ledgerFileStat(path: string): Promise<Stats | null> {
  const realFile = await realpath(path).catch(() => null);
  if (realFile === null || basename(realFile) !== "quota-ledger.tsv") return null;
  const stat = await regularFileStat(realFile);
  return stat && stat.size <= MAX_HARNESS_FILE_BYTES ? stat : null;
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

/** Whether a path does not exist, in contrast to one that cannot be read. */
export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** The sorted names in a directory. An unreadable directory has none. */
export async function listDir(path: string): Promise<string[]> {
  return (await readdir(path).catch(() => [])).sort();
}

/** The valid `<name>.json` files of a directory. A dotfile is an unfinished write. */
export async function readJsonFiles<T>(dir: string, schema: Schema<T>): Promise<{ name: string; value: T }[]> {
  const files = (await listDir(dir)).filter((entry) => /^[^.].*\.json$/.test(entry));
  const read = await Promise.all(
    files.map(async (entry) => {
      const path = join(dir, entry);
      if (!(await regularFileStat(path))) return null;
      try {
        const value = parse(schema, JSON.parse(await readFile(path, "utf8")));
        return { name: entry.slice(0, -".json".length), value };
      } catch {
        return null;
      }
    }),
  );
  return read.filter((file) => file !== null);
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

/** The time as `2026-01-02T03:04:05.678Z`, or null without a UTC offset or for a day that does not exist. */
export function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const text = value.trim();
  // Require an explicit UTC indicator or ISO date-time so bare strings never parse as local dates.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    return null;
  }
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return null;
  // Verify calendar validity (e.g. reject 2026-02-30).
  const iso = new Date(ms).toISOString();
  if (text.endsWith("Z") && iso.slice(0, 10) !== text.slice(0, 10)) return null;
  return iso;
}

/**
 * Keeps the last result of `load` for `ttlMs`, and shares a running call. `load` must handle its own
 * errors, as a rejection would be kept, too.
 */
export function cachedFor<T>(
  ttlMs: number,
  load: (key: string) => Promise<T>,
): (key: string, nowMs: number) => Promise<T> {
  let last: { key: string; at: number; result: Promise<T> } | null = null;
  return (key, nowMs) => {
    if (last?.key !== key || nowMs < last.at || nowMs - last.at >= ttlMs) {
      last = { key, at: nowMs, result: load(key) };
    }
    return last.result;
  };
}
