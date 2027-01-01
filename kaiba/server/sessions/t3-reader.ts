import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { T3_DATABASE } from "../config.ts";
import { isMissing, verifyRegularFileInside } from "../fs-util.ts";
import type { T3Thread } from "./t3-read-process.ts";

export type { T3Pr, T3Question, T3Run, T3Thread } from "./t3-read-process.ts";

/** Callers within this time share a reading, as the waits ask for each node. */
const TTL_MS = 5_000;
/** The database can have many gigabytes, and the first reading after a start finds nothing in memory. */
const TIMEOUT_MS = 120_000;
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

/** How long a step through all threads may take before the server answers others. */
const TURN_MS = 8;

/** Calls `step` for each item, and lets the server do something else from time to time. */
export async function inTurns<T>(items: Iterable<T>, step: (item: T) => void): Promise<void> {
  let end = performance.now() + TURN_MS;
  for (const item of items) {
    step(item);
    if (performance.now() < end) continue;
    await new Promise((resolve) => setImmediate(resolve));
    end = performance.now() + TURN_MS;
  }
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
  /** The last one that could be read. */
  #good: { readonly sinceMs: number; readonly ids: ReadonlySet<string>; readonly reading: T3Reading } | null = null;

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
    result.then(
      (reading) => {
        end(true);
        if (reading) this.#good = { sinceMs, ids: wanted, reading };
      },
      () => end(false),
    );
    return result;
  }

  /**
   * The same for somebody who cannot wait: after `patienceMs`, it is the last reading, if that has all of
   * them. `isLate` says so. Rejects without one.
   */
  async readSoon(
    sinceMs: number,
    ids: Iterable<string>,
    patienceMs: number,
  ): Promise<{ reading: T3Reading | null; isLate: boolean }> {
    const wanted = [...ids];
    const before = this.#good;
    const isEnough = before !== null && before.sinceMs <= sinceMs && wanted.every((id) => before.ids.has(id));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The reading of T3 Code takes long")), patienceMs);
    });
    try {
      return { reading: await Promise.race([this.read(sinceMs, wanted), late]), isLate: false };
    } catch (error) {
      if (!isEnough) throw error;
      return { reading: before.reading, isLate: true };
    } finally {
      clearTimeout(timer);
    }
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
    const byId = new Map<string, T3Thread>();
    await inTurns(threads, (thread) => byId.set(thread.id, thread));
    return { threads, byId, environment, at };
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
    const chunks: string[] = [];
    let stderr = "";
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-1_000);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(parseLines(chunks));
      else reject(new Error(stderr.trim() || "The reading of T3 Code was stopped"));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ path, since: new Date(sinceMs).toISOString(), ids: [...ids] }));
  });
}

/** Not all at once, as JSON of many megabytes would stop the server. */
async function parseLines(chunks: readonly string[]): Promise<T3Thread[]> {
  const threads: T3Thread[] = [];
  await inTurns(linesOf(chunks), (line) => threads.push(JSON.parse(line) as T3Thread));
  return threads;
}

function* linesOf(chunks: readonly string[]): Generator<string> {
  let rest = "";
  for (const chunk of chunks) {
    let start = 0;
    for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
      yield rest + chunk.slice(start, end);
      rest = "";
      start = end + 1;
    }
    rest += chunk.slice(start);
  }
}

const readers = new Map<string, T3Reader>();

/** The same reader for everybody who asks about this folder, so they share its readings. */
export function t3ReaderOf(userdataDir: string): T3Reader {
  const reader = readers.get(userdataDir) ?? new T3Reader(userdataDir);
  readers.set(userdataDir, reader);
  return reader;
}
