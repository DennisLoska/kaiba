import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { ensurePrivateDir, MAX_HARNESS_FILE_BYTES, rejectSymlink } from "../fs-util.ts";

/** The text of a small regular file, or null without the file. It throws for a symlink or a large file. */
export function readPrivateFile(path: string): string | null {
  let file: number;
  try {
    file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > MAX_HARNESS_FILE_BYTES) throw new Error("Not a small regular file");
    return readFileSync(file, "utf8");
  } finally {
    closeSync(file);
  }
}

/** Replaces a file in one step, so a crash leaves the old or the new one. Only the user can read it. */
export function writePrivateFile(path: string, text: string): void {
  if (Buffer.byteLength(text) > MAX_HARNESS_FILE_BYTES) throw new Error("Too large to store");
  ensurePrivateDir(dirname(path));
  rejectSymlink(path);
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    renameSync(temp, path);
  } catch (error) {
    removeFile(temp);
    throw error;
  }
}

/** Deletes one file, if it is there. */
export function removeFile(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // It is already gone.
  }
}
