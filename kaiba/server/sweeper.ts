import { execFile } from "node:child_process";
import type { WorldProcesses } from "../src/shared/contracts.ts";
import { parse, sweepSchema } from "../src/shared/schemas.ts";
import type { SweepConfig } from "./config.ts";
import type { Env } from "./sessions/processes.ts";

/**
 * Ends the processes whose command or session is gone, at the start and then periodically. `epic-gate` decides
 * and ends, and keeps its records on disk. So a restart of Kaiba forgets nothing, and there is one set of
 * rules about what may be ended.
 */
export interface Sweeper {
  start(): void;
  /** A sweep that runs goes on by itself, so it never stops between the two steps of ending something. */
  stop(): void;
  /** What the last sweep found, or undefined before the first one. */
  view(): WorldProcesses | undefined;
}

export interface SweeperOptions extends SweepConfig {
  /** Null never sweeps. */
  readonly epicGate: string | null;
  readonly env: Env;
  /** Runs `epic-gate` with these arguments and resolves with its stdout. */
  readonly run?: (args: readonly string[]) => Promise<string>;
  /** Calls `next` after that time, and returns what prevents it. */
  readonly schedule?: (next: () => void, ms: number) => () => void;
}

export function createSweeper(options: SweeperOptions): Sweeper {
  const { epicGate, env, intervalMs, dryRun } = options;
  const run = options.run ?? ((args) => runGate(epicGate ?? "", args, env));
  const schedule = options.schedule ?? scheduleTimeout;
  const args = ["procs", "sweep", ...(dryRun ? ["--dry-run"] : [])];
  let last: WorldProcesses | undefined;
  let lastProblem = "";
  let cancel: (() => void) | null = null;
  let isStopped = true;

  const sweep = async (): Promise<void> => {
    try {
      const { data } = JSON.parse(await run(args)) as { data: unknown };
      const found = parse(sweepSchema, data);
      last = {
        dry_run: found.dry_run,
        running: found.running,
        orphans: found.dry_run ? found.ended : [],
        ended: found.recent,
        reported: found.reported,
      };
      lastProblem = "";
      for (const { id, name, reason } of found.dry_run ? [] : found.ended) {
        console.log(`kaiba: ended what was left of ${name} (${id}), as its ${reason} is over`);
      }
    } catch (error) {
      const problem = error instanceof Error ? error.message : String(error);
      // The same one every minute would fill the log.
      if (problem !== lastProblem) console.error(`kaiba: the sweep of processes failed: ${problem.slice(0, 300)}`);
      lastProblem = problem;
    }
    if (!isStopped) cancel = schedule(() => void sweep(), intervalMs);
  };

  return {
    start() {
      if (epicGate === null || !isStopped) return;
      isStopped = false;
      void sweep();
    },
    stop() {
      isStopped = true;
      cancel?.();
      cancel = null;
    },
    view: () => last,
  };
}

function scheduleTimeout(next: () => void, ms: number): () => void {
  const timer = setTimeout(next, ms);
  return () => clearTimeout(timer);
}

/** A sweep that hangs must not be the last one. The next one goes on where it was cut off. */
const MAX_SWEEP_MS = 120_000;

const runGate = (epicGate: string, args: readonly string[], env: Env): Promise<string> =>
  new Promise((resolve, reject) => {
    const options = { env: { ...env } as NodeJS.ProcessEnv, maxBuffer: 16 * 1024 * 1024, timeout: MAX_SWEEP_MS };
    const child = execFile(epicGate, [...args], options, (error, stdout, stderr) => {
      if (error) reject(new Error(stderr.trim() || stdout.trim() || error.message));
      else resolve(stdout);
    });
    child.unref();
  });
