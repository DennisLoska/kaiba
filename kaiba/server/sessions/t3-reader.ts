import { spawn } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { T3_DATABASE } from "../config.ts";
import { isMissing, verifyRegularFileInside } from "../fs-util.ts";
import type { T3Thread } from "./t3-read-process.ts";

export type { T3Pr, T3Question, T3Run, T3Thread } from "./t3-read-process.ts";

/**
 * Callers within this time share a reading, as the waits ask for each node. They also share an error: a
 * locked database takes seconds to say so, and that for each node would hold up all the others.
 */
const TTL_MS = 5_000;
/** The database can have many gigabytes, and the first reading after a start finds nothing in memory. */
const TIMEOUT_MS = 120_000;
/** An ID that nobody has asked for since then is of no interest any more. */
const WANTED_MS = 10 * 60_000;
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
  failedAt: number | null;
}

/** One that could be read, and what was asked for. */
interface Answer {
  readonly sinceMs: number;
  readonly ids: ReadonlySet<string>;
  readonly reading: T3Reading;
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
  /** Ends the reading that goes on. */
  readonly #closed = new AbortController();
  /** When each ID was last asked for. The next reading has them all, so that everybody can share it. */
  readonly #wanted = new Map<string, number>();
  #last: Call | null = null;
  #good: Answer | null = null;

  constructor(userdataDir: string, { now = Date.now, ttlMs = TTL_MS, timeoutMs = TIMEOUT_MS }: T3ReaderOptions = {}) {
    this.#userdataDir = userdataDir;
    this.#now = now;
    this.#ttlMs = ttlMs;
    this.#timeoutMs = timeoutMs;
  }

  /**
   * The threads with a change since then, and those with one of `ids`. Null when there is no database.
   * Rejects when it cannot be read, also when it is that of another version. Only one reading goes on at a
   * time, and a caller that it is not enough for waits for the next one. One that began before `notBefore` is
   * never enough.
   */
  async read(
    sinceMs: number,
    ids: Iterable<string> = [],
    notBefore = Number.NEGATIVE_INFINITY,
  ): Promise<T3Reading | null> {
    const wanted = [...ids];
    for (const id of wanted) this.#wanted.set(id, this.#now());
    for (;;) {
      if (this.#closed.signal.aborted) throw new Error("Kaiba is stopping");
      const last = this.#last;
      if (last && !last.isRunning && last.startedAt < notBefore) return this.#start(sinceMs).result;
      if (last && last.failedAt !== null) {
        const age = this.#now() - last.failedAt;
        // Below 0, the clock was set back.
        return age >= 0 && age < this.#ttlMs ? last.result : this.#start(sinceMs).result;
      }
      const isFresh = last !== null && (last.isRunning || this.#now() - last.startedAt < this.#ttlMs);
      if (last && isFresh && last.startedAt >= notBefore && (last.isRunning ? isAsked(last, sinceMs, wanted) : this.#hasAll(sinceMs, wanted))) {
        return last.result;
      }
      if (!last?.isRunning) return this.#start(sinceMs).result;
      await last.result.catch(() => {});
    }
  }

  /** Whether the last answer says everything about these. */
  #hasAll(sinceMs: number, ids: readonly string[]): boolean {
    const good = this.#good;
    return good !== null && good.sinceMs <= sinceMs && ids.every((id) => good.ids.has(id) || good.reading.byId.has(id));
  }

  #start(sinceMs: number): Call {
    const startedAt = this.#now();
    for (const [id, at] of this.#wanted) if (startedAt - at > WANTED_MS) this.#wanted.delete(id);
    const ids = new Set(this.#wanted.keys());
    const call: Call = { sinceMs, ids, result: this.#run(sinceMs, ids), startedAt, isRunning: true, failedAt: null };
    this.#last = call;
    call.result.then(
      (reading) => {
        call.isRunning = false;
        this.#good = reading && { sinceMs, ids, reading };
        if (!reading) this.#last = null;
      },
      () => {
        call.isRunning = false;
        call.failedAt = this.#now();
      },
    );
    return call;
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
    const isEnough = this.#hasAll(sinceMs, wanted);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("The reading of T3 Code takes long")), patienceMs);
    });
    try {
      return { reading: await Promise.race([this.read(sinceMs, wanted), late]), isLate: false };
    } catch (error) {
      if (!before || !isEnough) throw error;
      return { reading: before.reading, isLate: true };
    } finally {
      clearTimeout(timer);
    }
  }

  /** Ends the reading that goes on. There is none after that. */
  close(): void {
    this.#closed.abort();
    if (readers.get(this.#userdataDir) === this) readers.delete(this.#userdataDir);
  }

  async #run(sinceMs: number, ids: ReadonlySet<string>): Promise<T3Reading | null> {
    const path = join(this.#userdataDir, T3_DATABASE);
    const verified = await verifyRegularFileInside(path, this.#userdataDir);
    if (!verified) {
      await lstat(path).catch((error) => {
        if (!isMissing(error)) throw error;
      });
      return null;
    }
    const at = this.#now();
    const threads = await runProcess(verified, sinceMs, ids, AbortSignal.any([this.#closed.signal, AbortSignal.timeout(this.#timeoutMs)]));
    const named = (await readFile(join(this.#userdataDir, "environment-id"), "utf8").catch(() => "")).trim();
    const environment = ENVIRONMENT.test(named) ? named : "local";
    const byId = new Map<string, T3Thread>();
    await inTurns(threads, (thread) => byId.set(thread.id, thread));
    return { threads, byId, environment, at };
  }
}

const isAsked = (call: Call, sinceMs: number, ids: readonly string[]): boolean =>
  call.sinceMs <= sinceMs && ids.every((id) => call.ids.has(id));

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
