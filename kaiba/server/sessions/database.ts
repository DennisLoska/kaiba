import { Database } from "bun:sqlite";
import { lstat } from "node:fs/promises";
import { isMissing, verifyRegularFileInside } from "../fs-util.ts";

/** Takes the reason why something could not be read, which is not the same as that it is not there. */
export type OnUnreadable = (error: unknown) => void;

/**
 * Reads a database of a provider, without ever writing to it. Null when it is missing or outside of
 * `root`, and also when it is locked or from a version with other tables. Only the last two are reported.
 */
export async function readDatabase<T>(
  path: string,
  root: string,
  read: (db: Database) => T,
  onUnreadable?: OnUnreadable,
): Promise<T | null> {
  const verified = await verifyRegularFileInside(path, root);
  if (!verified) {
    await lstat(path).catch((error) => {
      if (!isMissing(error)) onUnreadable?.(error);
    });
    return null;
  }
  let db: Database | null = null;
  try {
    db = new Database(verified, { readonly: true });
    db.exec("PRAGMA busy_timeout = 250;");
    return read(db);
  } catch (error) {
    onUnreadable?.(error);
    return null;
  } finally {
    db?.close(false);
  }
}

export function isoTime(ms: unknown): string | null {
  return typeof ms === "number" && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : null;
}
