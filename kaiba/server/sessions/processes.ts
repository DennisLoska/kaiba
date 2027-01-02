import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { listDir, regularDirStat, regularFileStat } from "../fs-util.ts";
import { parseRecord, SendError } from "./adapter.ts";
import { redactSecrets } from "./redact.ts";

export type Env = Readonly<Record<string, string | undefined>>;

const MAX_REGISTRY_FILE_BYTES = 64 * 1024;
const MAX_ERROR_CHARS = 300;
const STDERR_BYTES = 4 * 1024;
const KILL_AFTER_MS = 3_000;

/**
 * Whether a process has a lock on `path`, from the table of the kernel, because taking the lock to test
 * it could stop the agent from getting it. The table has other device numbers than `stat` on btrfs, so
 * only the inode counts. Null when the table is unreadable.
 */
export async function isFileLocked(path: string, procDir: string): Promise<boolean | null> {
  const table = await readFile(join(procDir, "locks"), "utf8").catch(() => null);
  if (table === null) return null;
  const stat = await regularFileStat(path);
  if (!stat) return false;
  return table.split("\n").some((line) => line.split(/\s+/).some((cell) => cell.endsWith(`:${stat.ino}`)));
}

/**
 * Whether a running Claude Code process has the session, from `sessions/<pid>.json`. A PID can belong to
 * another process by now, so its start time has to match. Null when that is not certain: without the
 * registry or the process table, or when a running process has an entry that cannot be read.
 */
export async function isHeldByClaude(
  registryDir: string,
  sessionId: string,
  procDir: string,
): Promise<boolean | null> {
  if (!(await regularDirStat(registryDir))) return null;
  // Without a process table, every process would look like one that has ended.
  if ((await readFile(join(procDir, "locks"), "utf8").catch(() => null)) === null) return null;
  let isUncertain = false;
  for (const name of await listDir(registryDir)) {
    // The `.key` files next to them are credentials, so they are never opened.
    if (!/^\d+\.json$/.test(name)) continue;
    const path = join(registryDir, name);
    const stat = await regularFileStat(path);
    const isReadable = stat !== null && stat.size <= MAX_REGISTRY_FILE_BYTES;
    const entry = isReadable ? parseRecord(await readFile(path, "utf8").catch(() => "")) : null;
    if (entry && entry.sessionId !== sessionId) continue;
    const startTime = await processStartTime(procDir, name.slice(0, -".json".length));
    if (!entry) {
      // Claude Code may be writing it at this moment.
      if (startTime !== null) isUncertain = true;
      continue;
    }
    if (startTime !== null && (entry.procStart === undefined || `${entry.procStart}` === startTime)) {
      return true;
    }
  }
  return isUncertain ? null : false;
}

/** Field 22 of `/proc/<pid>/stat`, or null for a process that has ended. */
async function processStartTime(procDir: string, pid: string): Promise<string | null> {
  const stat = await readFile(join(procDir, pid, "stat"), "utf8").catch(() => null);
  if (stat === null) return null;
  // The name can itself contain spaces and parentheses.
  const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(" ");
  return fields[0] === "Z" || fields[0] === "X" ? null : (fields[19] ?? null);
}

export interface CliCall {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Env;
  /** Goes to stdin, where no other user of the host can read it and no text is an option. */
  readonly input?: string;
  readonly signal: AbortSignal;
  /** Gets what the CLI writes to stdout. Without it, that is dropped. */
  readonly output?: (chunk: string) => void;
  /**
   * Runs the CLI in a process group of its own, so a stop also ends the tools that it has started. Not
   * for a CLI that can start a shared service, as that would be in the group, too.
   */
  readonly ownGroup?: boolean;
}

export type RunCli = (call: CliCall) => Promise<void>;

/** A CLI that has run and failed. `code` is null when a signal ended it. */
export class ExitError extends SendError {
  readonly code: number | null;
  constructor(code: number | null, message: string) {
    super(message);
    this.code = code;
  }
}

/** The absolute path of a CLI on the PATH of the server, or null. */
export function findCommand(name: string, env: Env): string | null {
  return Bun.which(name, { PATH: env.PATH ?? "" });
}

/** Runs a CLI without a shell until it ends. It throws a SendError with the end of its stderr. */
export const runCli: RunCli = ({ command, args, cwd, env, input, signal, output, ownGroup = false }) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new SendError("Kaiba is stopping"));
      return;
    }
    const child = spawn(command, [...args], {
      cwd,
      env: { ...env } as NodeJS.ProcessEnv,
      shell: false,
      detached: ownGroup,
      stdio: ["pipe", output ? "pipe" : "ignore", "pipe"],
    });
    if (output) child.stdout?.setEncoding("utf8").on("data", output);
    let stderr = "";
    let isCut = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    let hasGroup = ownGroup;
    /** Signal 0 only tests whether the group still exists. */
    const signalGroup = (name: NodeJS.Signals | 0) => {
      // Without a PID nothing has started, and a wrong number could reach the group of Kaiba.
      if (!hasGroup || !child.pid) return;
      try {
        process.kill(-child.pid, name);
      } catch {
        // The group is empty, so its number can soon belong to another one.
        hasGroup = false;
      }
    };
    const end = (name: NodeJS.Signals) => {
      if (ownGroup) signalGroup(name);
      else child.kill(name);
    };
    const abort = () => {
      end("SIGTERM");
      killTimer = setTimeout(() => end("SIGKILL"), KILL_AFTER_MS);
    };
    signal.addEventListener("abort", abort, { once: true });
    const finish = (error: SendError | null) => {
      clearTimeout(killTimer);
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    };
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
      isCut ||= stderr.length > STDERR_BYTES;
      stderr = stderr.slice(-STDERR_BYTES);
    });
    child.on("error", () => finish(new SendError("The command of the agent did not start")));
    // `close` can come much later, when a process outside of the group still has stderr.
    child.on("exit", () => signalGroup(0));
    child.on("close", (code) => {
      // A tool that ignores SIGTERM and has closed its output is still running.
      if (signal.aborted) signalGroup("SIGKILL");
      if (signal.aborted) finish(new SendError("Kaiba stopped before the turn ended"));
      else if (code === 0) finish(null);
      else finish(new ExitError(code, `The agent ended with code ${code}. ${lastLines(stderr, isCut)}`.trim()));
    });
    // The agent can end before it reads everything.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input ?? "");
  });

/**
 * The arguments that let `epic-gate` start a command in its own place, with the same PID, input and output.
 * It writes down what belongs to the command, and ends what is left of it. `owner` is the process that it
 * ends with, or null when it goes on without Kaiba.
 */
export function trackedStart(
  epicGate: string,
  owner: number | null,
  label: string,
  command: string,
  args: readonly string[],
): { command: string; args: string[] } {
  const session = owner === null ? ["--no-session"] : ["--session-pid", `${owner}`];
  return { command: epicGate, args: ["start", "--foreground", ...session, "--label", label, "--", command, ...args] };
}

/**
 * `runCli`, but a turn also ends when Kaiba is killed, with everything that it started. Not for a CLI that
 * can start a shared service.
 */
export const createTrackedCli = (epicGate: string | null): RunCli =>
  epicGate === null
    ? runCli
    : (call) => {
        if (!call.ownGroup) return runCli(call);
        return runCli({ ...call, ...trackedStart(epicGate, process.pid, `${basename(call.command)} turn`, call.command, call.args) });
      };

/** A first line that is cut inside a secret no longer looks like one, so it is left out. */
function lastLines(stderr: string, isCut: boolean): string {
  const firstEnd = stderr.indexOf("\n");
  const text = !isCut ? stderr : firstEnd === -1 ? "" : stderr.slice(firstEnd + 1);
  const lines = redactSecrets(text.replace(/\u001b\[[0-9;]*m/g, "")).trim().split("\n");
  let last = (lines.pop() ?? "").slice(0, MAX_ERROR_CHARS);
  while (lines.length > 0 && last.length + (lines.at(-1) ?? "").length < MAX_ERROR_CHARS) {
    last = `${lines.pop()}\n${last}`;
  }
  return last;
}
