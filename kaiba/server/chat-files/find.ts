import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import type { SessionProvider } from "../../src/shared/sessions.ts";
import type { Config } from "../config.ts";

/** A long screenshot of a large screen fits, and so does a report with its pictures inside. */
export const MAX_FILE_BYTES = 16 * 1024 * 1024;
/** A recording of some minutes. Each part that a player asks for reads all of it. */
export const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const MAX_PATH_CHARS = 4_096;
export const HTML_TYPE = "text/html; charset=utf-8";

const TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".html": HTML_TYPE,
  ".htm": HTML_TYPE,
};

/** A hidden folder can hold anything. Tools write screenshots and reports to these. */
const OUTPUT_FOLDERS: ReadonlySet<string> = new Set([".verify", ".screenshots", ".artifacts", ".playwright-mcp"]);
const SECRET_FOLDER = /^(?:secrets?|credentials?|private[-_]?keys?)$/i;
const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

/** Where the files of a session can be. */
export interface SessionPlaces {
  /** The ID of the session, which names the folder of its uploads. */
  readonly id?: string;
  /** More than one for a thread in T3 Code, which consists of sessions of other providers. */
  readonly sessions: readonly {
    readonly provider: SessionProvider;
    readonly nativeId: string;
    readonly cwd: string | null;
  }[];
  /** The issues that it is an agent of. `epic-gate` gives each one a temp folder. */
  readonly nodes: readonly { readonly epicId: string; readonly issue: string }[];
}

export interface ChatFile {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly type: string;
}

/** The image, video or HTML file at a path that was named in a chat, or null if none of these sessions may show it. */
export type FindFile = (path: string, places: Iterable<SessionPlaces>) => Promise<ChatFile | null>;

interface Root {
  /** Without any symlink. */
  readonly path: string;
  /** For a folder that several sessions share: what the names of its files have to match. */
  readonly name?: RegExp;
}

/**
 * The path comes from a model, so it decides nothing. It is resolved first, and then the file that it leads
 * to has to be in the checkout of a session, among its attachments, or in its own temp folder.
 */
export function createFileFinder(
  config: Pick<Config, "homeDir" | "agentWorldDir" | "env"> &
    Partial<Pick<Config, "uploadsDir">> & { readonly sessionRoots: Pick<Config["sessionRoots"], "t3code"> },
): FindFile {
  const { homeDir, agentWorldDir, env, sessionRoots, uploadsDir } = config;
  const claudeTemp = join(env.CLAUDE_CODE_TMPDIR || "/tmp", `claude-${process.getuid?.() ?? 0}`);

  const rootsOf = async ({ id, sessions, nodes }: SessionPlaces): Promise<Root[]> => {
    const folders: Promise<string | null>[] = [];
    const roots: Root[] = [];
    for (const { provider, nativeId, cwd } of sessions) {
      const checkout = cwd && (await checkoutOf(cwd, homeDir));
      if (checkout) roots.push({ path: checkout });
      if (provider === "claudeAgent" && cwd) {
        folders.push(ownFolder(claudeTemp, cwd.replace(/[^A-Za-z0-9]/g, "-"), nativeId));
      }
      const attachments = provider === "t3code" && sessionRoots.t3code && (await real(join(sessionRoots.t3code, "attachments")));
      // All threads share this folder, and a name starts with the ID of its thread.
      if (attachments) {
        const thread = nativeId.replace(/[^A-Za-z0-9_-]+/g, "-");
        // Some files have their type before the extension as well, as in `-mp4.mp4`.
        roots.push({ path: attachments, name: new RegExp(`^${thread}-${UUID}(?:-(?:html|mp4|m4v|webm|mov|ogv))?\\.[a-z0-9]+$`) });
      }
    }
    for (const { epicId, issue } of nodes) folders.push(ownFolder(agentWorldDir, "tmp", epicId, issue));
    // What the user has attached to a message for this session.
    if (id && uploadsDir) folders.push(ownFolder(uploadsDir, id));
    const existing = await Promise.all(folders);
    return [...roots, ...existing.flatMap((path) => (path ? [{ path }] : []))];
  };

  return async (path, places) => {
    if (path === "" || path.length > MAX_PATH_CHARS || path.includes("\0")) return null;
    const absolute = isAbsolutePath(path) ? await typed(path.startsWith("~/") ? join(homeDir, path.slice(2)) : path) : null;
    if (isAbsolutePath(path) && !absolute) return null;
    for (const place of places) {
      const roots = await rootsOf(place);
      const bases = new Set([...place.sessions.flatMap(({ cwd }) => cwd ?? []), ...roots.map((root) => root.path)]);
      const files = absolute ? [absolute] : await Promise.all([...bases].map((base) => typed(resolve(base, path))));
      for (const file of files) {
        if (!file || !roots.some((root) => isShownIn(root, file.path))) continue;
        const bytes = await readWhole(file.path, isVideo(file.type) ? MAX_VIDEO_BYTES : MAX_FILE_BYTES);
        if (bytes) return { bytes, type: file.type };
      }
    }
    return null;
  };
}

export const isVideo = (type: string): boolean => type.startsWith("video/");

export const isAbsolutePath = (path: string): boolean => path.startsWith("/") || path.startsWith("~/");

/** Where a path leads to, and the type of that. */
async function typed(path: string): Promise<{ path: string; type: string } | null> {
  const file = await real(path);
  const type = file && TYPES[extname(file).toLowerCase()];
  return type ? { path: file, type } : null;
}

const real = (path: string): Promise<string | null> => realpath(path).catch(() => null);

/** A temp folder, or null if a symlink has taken its place or that of a folder above it. */
async function ownFolder(base: string, ...names: string[]): Promise<string | null> {
  const [realBase, folder] = await Promise.all([real(base), real(join(base, ...names))]);
  return realBase !== null && folder === join(realBase, ...names) ? folder : null;
}

/** Both without symlinks. */
function isShownIn({ path, name }: Root, file: string): boolean {
  if (!file.startsWith(path + sep)) return false;
  const folders = relative(path, file).split(sep);
  const own = folders.pop() ?? "";
  if (own.startsWith(".") || (name && (folders.length > 0 || !name.test(own)))) return false;
  return folders.every((folder) => (folder.startsWith(".") ? OUTPUT_FOLDERS.has(folder) : !SECRET_FOLDER.test(folder)));
}

/**
 * The top of the Git checkout that a folder is in. Anything else could be a folder with everything of the
 * user, and so could a checkout that has the home folder in it.
 */
async function checkoutOf(cwd: string, homeDir: string): Promise<string | null> {
  const [start, home] = await Promise.all([real(cwd), real(homeDir)]);
  if (start === null) return null;
  for (let dir = start; ; dir = dirname(dir)) {
    if (dir === dirname(dir) || dir === home || home?.startsWith(dir + sep)) return null;
    if (await lstat(join(dir, ".git")).catch(() => null)) return dir;
  }
}

/** Not by its path again after the check of its size, and never a pipe that could block. */
async function readWhole(path: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size === 0 || stat.size > maxBytes) return null;
    const bytes = new Uint8Array(stat.size);
    const { bytesRead } = await file.read(bytes, 0, stat.size, 0);
    return bytes.subarray(0, bytesRead);
  } catch {
    return null;
  } finally {
    await file.close();
  }
}
