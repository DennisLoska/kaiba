import { constants, type Stats } from "node:fs";
import { type FileHandle, lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { isMissing, regularDirStat, regularFileStat, verifyRegularFileInside } from "../fs-util.ts";
import type { OnUnreadable } from "./database.ts";

const HEAD_CHUNK_BYTES = 64 * 1024;
const MAX_HEAD_BYTES = 768 * 1024;
const LIST_TTL_MS = 5_000;
const STAT_TTL_MS = 60_000;
const PARALLEL_HEADS = 16;

/** Opens a regular file below `root`, or null. It follows no symlink that leads out of `root`. */
export async function openInside(
  path: string,
  root: string,
  onUnreadable?: OnUnreadable,
): Promise<FileHandle | null> {
  const verified = await verifyRegularFileInside(path, root);
  if (!verified) return null;
  return open(verified, constants.O_RDONLY | constants.O_NOFOLLOW).catch((error) => {
    if (!isMissing(error)) onUnreadable?.(error);
    return null;
  });
}

export async function readBytes(file: FileHandle, start: number, length: number): Promise<Buffer> {
  const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, start);
  return buffer.subarray(0, bytesRead);
}

/** The start of a transcript. `done` is false when a later read can still find more. */
export interface TranscriptHead {
  readonly cwd: string | null;
  readonly branch: string | null;
  readonly title: string | null;
  readonly prompt: string;
  readonly done: boolean;
}

export interface TranscriptFile {
  readonly id: string;
  readonly path: string;
  readonly updatedMs: number;
}

type FileStat = Pick<Stats, "mtimeMs" | "ino" | "size">;

interface IndexedFile {
  readonly id: string;
  readonly path: string;
  stat: FileStat;
  head: { value: TranscriptHead; stat: FileStat } | null;
}

export interface TranscriptIndexOptions {
  readonly root: string;
  /** Names of the folder levels between `root` and the transcripts. */
  readonly levels: readonly RegExp[];
  /** The first group is the session ID. */
  readonly file: RegExp;
  /** Reads complete lines from the start of a file. */
  readonly parseHead: (lines: readonly string[]) => TranscriptHead;
  readonly now?: () => number;
}

/**
 * Thousands of transcripts, indexed by path, mtime and head. A request lists only the folders that have
 * changed, and reads the head of a file once, as transcripts only grow at their end.
 */
export class TranscriptIndex {
  readonly root: string;
  /** Files whose head has been read, for the tests. */
  headReads = 0;
  readonly #options: TranscriptIndexOptions;
  readonly #now: () => number;
  readonly #dirs = new Map<string, { mtimeMs: number; files: Map<string, IndexedFile> }>();
  #listedAt = Number.NEGATIVE_INFINITY;
  #statAt = Number.NEGATIVE_INFINITY;
  #refresh: Promise<void> | null = null;
  /** What the last listing could not read. */
  #unreadable: unknown[] = [];

  constructor(options: TranscriptIndexOptions) {
    this.root = options.root;
    this.#options = options;
    this.#now = options.now ?? Date.now;
  }

  /** The transcripts that changed since `sinceMs` with their heads. A limit here would hide old epics. */
  async recent(
    sinceMs: number,
    onUnreadable?: OnUnreadable,
  ): Promise<(TranscriptFile & TranscriptHead)[]> {
    await this.#update();
    for (const error of this.#unreadable) onUnreadable?.(error);
    const files = [...this.#dirs.values()]
      .flatMap(({ files }) => [...files.values()])
      .filter(({ stat }) => stat.mtimeMs >= sinceMs);
    const found: (TranscriptFile & TranscriptHead)[] = [];
    for (let start = 0; start < files.length; start += PARALLEL_HEADS) {
      const heads = await Promise.all(
        files.slice(start, start + PARALLEL_HEADS).map(async (file) => {
          const head = await this.#head(file, onUnreadable);
          return head
            ? { ...head, id: file.id, path: file.path, updatedMs: file.stat.mtimeMs }
            : null;
        }),
      );
      found.push(...heads.filter((head) => head !== null));
    }
    return found;
  }

  /** One transcript with its current mtime. */
  async find(id: string): Promise<(TranscriptFile & TranscriptHead) | null> {
    let file = this.#known(id);
    if (!file) {
      await this.#update();
      file = this.#known(id);
    }
    if (!file) return null;
    const stat = await regularFileStat(file.path);
    if (!stat) return null;
    file.stat = stat;
    const head = await this.#head(file);
    return head ? { ...head, id, path: file.path, updatedMs: stat.mtimeMs } : null;
  }

  #known(id: string): IndexedFile | undefined {
    for (const { files } of this.#dirs.values()) {
      const file = files.get(id);
      if (file) return file;
    }
    return undefined;
  }

  #update(): Promise<void> {
    if (this.#now() - this.#listedAt < LIST_TTL_MS) return Promise.resolve();
    this.#refresh ??= this.#list().finally(() => {
      this.#refresh = null;
    });
    return this.#refresh;
  }

  async #list(): Promise<void> {
    const restat = this.#now() - this.#statAt >= STAT_TTL_MS;
    this.#unreadable = [];
    let dirs = [this.root];
    for (const level of this.#options.levels) {
      const below = await Promise.all(
        dirs.map(async (dir) => {
          const names = (await this.#names(dir)) ?? [];
          return names.filter((name) => level.test(name)).map((name) => join(dir, name));
        }),
      );
      dirs = below.flat();
    }
    const live = new Set(dirs);
    for (const dir of this.#dirs.keys()) if (!live.has(dir)) this.#dirs.delete(dir);
    await Promise.all(dirs.map((dir) => this.#listDir(dir, restat)));
    this.#listedAt = this.#now();
    if (restat) this.#statAt = this.#listedAt;
  }

  /** Null when the folder cannot be read. A missing one is empty. */
  #names(dir: string): Promise<string[] | null> {
    return readdir(dir).catch((error) => {
      if (isMissing(error)) return [];
      this.#unreadable.push(error);
      return null;
    });
  }

  async #listDir(dir: string, restat: boolean): Promise<void> {
    // A symlink is no directory here, so a link inside the root cannot add another folder.
    const stat = await regularDirStat(dir);
    if (!stat) {
      this.#dirs.delete(dir);
      return;
    }
    const known = this.#dirs.get(dir);
    if (known?.mtimeMs === stat.mtimeMs && !restat) return;
    const names = await this.#names(dir);
    // What was found before is still the best answer, and the next listing tries again.
    if (!names) return;
    const files = new Map<string, IndexedFile>();
    await Promise.all(
      names.map(async (name) => {
        const id = this.#options.file.exec(name)?.[1];
        if (!id) return;
        const earlier = known?.files.get(id);
        const path = join(dir, name);
        if (earlier && !restat) {
          files.set(id, earlier);
          return;
        }
        const fileStat = await lstat(path).catch((error) => {
          if (!isMissing(error)) this.#unreadable.push(error);
          return null;
        });
        if (!fileStat?.isFile()) return;
        const { mtimeMs, ino, size } = fileStat;
        files.set(id, { id, path, stat: { mtimeMs, ino, size }, head: earlier?.head ?? null });
      }),
    );
    this.#dirs.set(dir, { mtimeMs: stat.mtimeMs, files });
  }

  async #head(file: IndexedFile, onUnreadable?: OnUnreadable): Promise<TranscriptHead | null> {
    const { head: cached, stat } = file;
    if (cached?.stat.ino === stat.ino) {
      // Two writes can share an mtime, so the size counts, too.
      const isSame = cached.stat.mtimeMs === stat.mtimeMs && cached.stat.size === stat.size;
      if (cached.value.done || isSame) return cached.value;
    }
    const value = await this.#readHead(file.path, onUnreadable);
    file.head = value ? { value, stat } : null;
    return value;
  }

  async #readHead(path: string, onUnreadable?: OnUnreadable): Promise<TranscriptHead | null> {
    const handle = await openInside(path, this.root, onUnreadable);
    if (!handle) return null;
    this.headReads += 1;
    try {
      let bytes = Buffer.alloc(0);
      while (true) {
        const chunk = await readBytes(handle, bytes.length, HEAD_CHUNK_BYTES);
        bytes = Buffer.concat([bytes, chunk]);
        const end = bytes.lastIndexOf(10);
        const lines = bytes.toString("utf8", 0, Math.max(end, 0)).split("\n");
        const head = this.#options.parseHead(lines);
        const isLast = bytes.length >= MAX_HEAD_BYTES;
        if (head.done || isLast || chunk.length < HEAD_CHUNK_BYTES) {
          return { ...head, done: head.done || isLast };
        }
      }
    } catch (error) {
      onUnreadable?.(error);
      return null;
    } finally {
      await handle.close();
    }
  }
}
