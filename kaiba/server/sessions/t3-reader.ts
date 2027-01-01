import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { T3_DATABASE } from "../config.ts";
import { isMissing, verifyRegularFileInside } from "../fs-util.ts";
import type { T3Thread } from "./t3-read-process.ts";

export type { T3Pr, T3Question, T3Run, T3Thread } from "./t3-read-process.ts";

/** Callers within this time share a reading, as the waits ask for each node. */
const TTL_MS = 5_000;
/** The database can have many gigabytes, and the first reading after a start finds nothing in memory. */
const TIMEOUT_MS = 60_000;
const ENVIRONMENT = /^[\w-]{1,64}$/;

export interface T3Reading {
  readonly threads: readonly T3Thread[];
  readonly byId: ReadonlyMap<string, T3Thread>;
  /** The name that T3 Code gives this host in the URL of a thread. */
  readonly environment: string;
  /** When it was read. */
  readonly at: number;
}

export interface T3ReaderOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly timeoutMs?: number;
}

interface Call {
  readonly sinceMs: number;
  readonly ids: ReadonlySet<string>;
  readonly result: Promise<T3Reading | null>;
  readonly startedAt: number;
  isRunning: boolean;
}

/**
 * Reads the threads of T3 Code in another process. SQLite answers a query in one go, and a search through
 * all threads takes longer than the server may stand still.
 */
export class T3Reader {
  readonly #userdataDir: string;
  readonly #now: () => number;
  readonly #ttlMs: number;
  readonly #timeoutMs: number;
  readonly #running = new Set<AbortController>();
  #last: Call | null = null;

  constructor(userdataDir: string, { now = Date.now, ttlMs = TTL_MS, timeoutMs = TIMEOUT_MS }: T3ReaderOptions = {}) {
    this.#userdataDir = userdataDir;
    this.#now = now;
    this.#ttlMs = ttlMs;
    this.#timeoutMs = timeoutMs;
  }

  /**
   * The threads with a change since then, and those with one of `ids`. Null when there is no database.
   * Rejects when it cannot be read, also when it is that of another version.
   */
  read(sinceMs: number, ids: Iterable<string> = []): Promise<T3Reading | null> {
    const wanted = new Set(ids);
    const last = this.#last;
    const covers = last !== null && last.sinceMs <= sinceMs && [...wanted].every((id) => last.ids.has(id));
    if (last && covers && (last.isRunning || this.#now() - last.startedAt < this.#ttlMs)) return last.result;

    const abort = new AbortController();
    const startedAt = this.#now();
    const result = this.#run(sinceMs, wanted, abort.signal);
    const call: Call = { sinceMs, ids: wanted, result, startedAt, isRunning: true };
    this.#running.add(abort);
    this.#last = call;
    const end = (isRead: boolean) => {
      call.isRunning = false;
      this.#running.delete(abort);
      // The next caller tries again after an error.
      if (!isRead && this.#last === call) this.#last = null;
    };
    result.then(() => end(true), () => end(false));
    return result;
  }

  /** Ends the readings that go on. */
  stop(): void {
    for (const abort of this.#running) abort.abort();
  }

  async #run(sinceMs: number, ids: ReadonlySet<string>, signal: AbortSignal): Promise<T3Reading | null> {
    const path = join(this.#userdataDir, T3_DATABASE);
    const verified = await verifyRegularFileInside(path, this.#userdataDir);
    if (!verified) {
      await lstat(path).catch((error) => {
        if (!isMissing(error)) throw error;
      });
      return null;
    }
    const at = this.#now();
    const threads = await runProcess(verified, sinceMs, ids, AbortSignal.any([signal, AbortSignal.timeout(this.#timeoutMs)]));
    const named = (await readFile(join(this.#userdataDir, "environment-id"), "utf8").catch(() => "")).trim();
    const environment = ENVIRONMENT.test(named) ? named : "local";
    return { threads, byId: new Map(threads.map((thread) => [thread.id, thread])), environment, at };
  }
}

function runProcess(
  path: string,
  sinceMs: number,
  ids: ReadonlySet<string>,
  signal: AbortSignal,
): Promise<T3Thread[]> {
  return new Promise((resolve, reject) => {
    // Bun loads the `.env` files of its folder, and there are none in this one. The process needs no variable.
    const child = spawn(process.execPath, [join(import.meta.dirname, "t3-read-process.ts")], {
      cwd: import.meta.dirname,
      env: {},
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
      signal,
      killSignal: "SIGKILL",
    });
    const threads: T3Thread[] = [];
    let stderr = "";
    let broken: unknown = null;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-1_000);
    });
    // Line by line, so that a long answer does not stop the server either.
    const lines = createInterface({ input: child.stdout, crlfDelay: Number.POSITIVE_INFINITY });
    lines.on("line", (line) => {
      try {
        threads.push(JSON.parse(line) as T3Thread);
      } catch (error) {
        broken = error;
      }
    });
    const linesEnd = new Promise<void>((done) => lines.on("close", done));
    child.on("error", reject);
    child.on("close", async (code) => {
      await linesEnd;
      if (code !== 0) reject(new Error(stderr.trim() || "The reading of T3 Code was stopped"));
      else if (broken) reject(broken);
      else resolve(threads);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ path, since: new Date(sinceMs).toISOString(), ids: [...ids] }));
  });
}

const readers = new Map<string, T3Reader>();

/** The same reader for everybody who asks about this folder, so they share its readings. */
export function t3ReaderOf(userdataDir: string): T3Reader {
  const reader = readers.get(userdataDir) ?? new T3Reader(userdataDir);
  readers.set(userdataDir, reader);
  return reader;
}
