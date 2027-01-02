import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, rmdirSync, type Stats, unlinkSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { SESSION_ID_PATTERN } from "../../src/shared/sessions.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_ID_PATTERN } from "../../src/shared/uploads.ts";
import { ensurePrivateDir } from "../fs-util.ts";

const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
/** An agent reads a file when it gets the message, which can wait for up to half a day. */
const MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const MAX_NAME_BYTES = 255;
const MAX_FILE_NAME_BYTES = 200;

/** The pictures that a page can show. Anything else, such as an SVG, is only a file. */
const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export interface Upload {
  readonly path: string;
  /** What it is called on disk, which is safe to show in one line. */
  readonly name: string;
  readonly size: number;
  /** Set for a picture that a page can show. */
  readonly image: string | null;
}

export type SaveResult =
  | { readonly ok: true; readonly value: { readonly id: string; readonly size: number } }
  | { readonly ok: false; readonly status: 400 | 413 | 507; readonly error: string };

export interface Uploads {
  save(sessionId: string, file: { readonly name: string; readonly type: string; readonly bytes: Uint8Array }): SaveResult;
  find(sessionId: string, id: string): Upload | null;
  remove(sessionId: string, id: string): boolean;
}

export interface UploadsOptions {
  readonly dir: string;
  readonly now?: () => number;
  readonly maxTotalBytes?: number;
}

/** Whether a client may call a file so. Kaiba still chooses the name on disk. */
export function isFileName(name: string): boolean {
  if (name === "" || name === "." || name === ".." || Buffer.byteLength(name) > MAX_NAME_BYTES) return false;
  return name.isWellFormed() && !/[\p{Cc}/\\]/u.test(name);
}

/**
 * The files that the user attaches to messages, each as `<dir>/<session>/<id>/<name>`. Only the user of
 * Kaiba can read them. The server chooses every part of the path.
 */
export function createUploads({ dir, now = Date.now, maxTotalBytes = MAX_TOTAL_BYTES }: UploadsOptions): Uploads {
  /** The folder of one upload, or null if any part is not a folder of its own. */
  const folderOf = (sessionId: string, id: string): string | null => {
    if (!SESSION_ID_PATTERN.test(sessionId) || !UPLOAD_ID_PATTERN.test(id)) return null;
    const session = join(dir, sessionId);
    const folder = join(session, id);
    return isFolder(dir) && isFolder(session) && isFolder(folder) ? folder : null;
  };

  const filesIn = (folder: string) =>
    namesIn(folder).flatMap((name) => {
      const stat = statOf(join(folder, name));
      return stat?.isFile() ? [{ name, path: join(folder, name), size: stat.size }] : [];
    });

  const removeFolder = (folder: string): void => {
    for (const name of namesIn(folder)) unlinkSync(join(folder, name));
    rmdirSync(folder);
  };

  /** Removes what is old, and gives the size of the rest. Nothing outside of `dir` is looked at. */
  const prune = (): number => {
    let total = 0;
    for (const sessionId of namesIn(dir)) {
      const session = join(dir, sessionId);
      if (!SESSION_ID_PATTERN.test(sessionId) || !isFolder(session)) continue;
      let kept = 0;
      for (const id of namesIn(session)) {
        const folder = join(session, id);
        const stat = UPLOAD_ID_PATTERN.test(id) ? statOf(folder) : null;
        if (!stat?.isDirectory()) continue;
        try {
          if (now() - stat.mtimeMs > MAX_AGE_MS) removeFolder(folder);
          else {
            kept++;
            total += filesIn(folder).reduce((sum, file) => sum + file.size, 0);
          }
        } catch (error) {
          console.error("kaiba: an old upload could not be removed:", error);
        }
      }
      if (kept === 0 && namesIn(session).length === 0) rmdirSync(session);
    }
    return total;
  };

  return {
    save(sessionId, { name, bytes }) {
      if (!SESSION_ID_PATTERN.test(sessionId) || !isFileName(name)) {
        return { ok: false, status: 400, error: "The name of the file is not valid" };
      }
      if (bytes.length === 0) return { ok: false, status: 400, error: "The file is empty" };
      if (bytes.length > MAX_UPLOAD_BYTES) {
        return { ok: false, status: 413, error: `A file can have at most ${MAX_UPLOAD_BYTES} bytes` };
      }
      ensurePrivateDir(dir);
      // No `await` from here, so two uploads cannot both take the last room.
      if (prune() + bytes.length > maxTotalBytes) {
        return { ok: false, status: 507, error: "Kaiba has no room for more files" };
      }
      const session = join(dir, sessionId);
      ensurePrivateDir(session);
      const id = `att_${randomBytes(16).toString("hex")}`;
      const folder = join(session, id);
      mkdirSync(folder, { mode: 0o700 });
      writeFileSync(join(folder, toFileName(name)), bytes, { mode: 0o600, flag: "wx" });
      return { ok: true, value: { id, size: bytes.length } };
    },
    find(sessionId, id) {
      const folder = folderOf(sessionId, id);
      const [file] = folder ? filesIn(folder) : [];
      if (!file) return null;
      return { ...file, image: IMAGE_TYPES[extname(file.name).toLowerCase()] ?? null };
    },
    remove(sessionId, id) {
      const folder = folderOf(sessionId, id);
      if (!folder) return false;
      removeFolder(folder);
      return true;
    },
  };
}

const statOf = (path: string): Stats | null => lstatSync(path, { throwIfNoEntry: false }) ?? null;
/** A symlink to a folder is none. */
const isFolder = (path: string): boolean => statOf(path)?.isDirectory() ?? false;

function namesIn(path: string): string[] {
  try {
    return readdirSync(path).sort();
  } catch {
    return [];
  }
}

/** Letters, digits, `.`, `_` and `-`, never hidden, and short enough for every file system. */
function toFileName(name: string): string {
  const safe = name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "_").replace(/^[._-]+/, "");
  const extension = /\.[\p{L}\p{N}]{1,16}$/u.exec(safe)?.[0] ?? "";
  let stem = safe.slice(0, safe.length - extension.length);
  while (Buffer.byteLength(stem + extension) > MAX_FILE_NAME_BYTES) stem = stem.slice(0, -1);
  return `${stem.toWellFormed()}${extension}` || "file";
}
