import { Database } from "bun:sqlite";
import { verifyRegularFileInside } from "../fs-util.ts";

/**
 * Reads a database of a provider, without ever writing to it. Null when it is missing, outside of
 * `root`, or from a version with other tables.
 */
export async function readDatabase<T>(
  path: string,
  root: string,
  read: (db: Database) => T,
): Promise<T | null> {
  const verified = await verifyRegularFileInside(path, root);
  if (!verified) return null;
  let db: Database | null = null;
  try {
    db = new Database(verified, { readonly: true });
    db.exec("PRAGMA busy_timeout = 250;");
    return read(db);
  } catch {
    return null;
  } finally {
    db?.close(false);
  }
}

export function isoTime(ms: unknown): string | null {
  return typeof ms === "number" && ms > 0 && ms < 8.64e15 ? new Date(ms).toISOString() : null;
}
