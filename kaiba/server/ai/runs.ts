import { spawn } from "node:child_process";
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { RunKind } from "../../src/shared/ai.ts";
import { withOrigin } from "../../src/shared/origin.ts";
import { type Env, findCommand, trackedStart } from "../sessions/processes.ts";
import { redactSecrets } from "../sessions/redact.ts";

const TAIL_BYTES = 4 * 1024;
const MAX_TAIL_CHARS = 400;

const INSTRUCTION =
  "Kaiba started this run from its chat, and nobody can answer a question. Work in a new worktree and " +
  "on a new branch, and never change the files of this checkout: other agents use it.";

export interface RunRequest {
  readonly id: string;
  readonly kind: RunKind;
  readonly folder: string;
  readonly goal: string;
  readonly sessionId: string;
  /** The new file for stdout and stderr, or null to drop both. */
  readonly outputPath: string | null;
}

export interface StartedRun {
  /** Null for a run without a process, as in a fixture. */
  readonly pid: number | null;
  /** Resolves with the exit code when the run ends, or with null when a signal ended it. */
  readonly exited: Promise<number | null>;
}

/** Starts a run, and rejects when it does not start. Tests replace it, so they never start an agent. */
export type RunStarter = (run: RunRequest) => Promise<StartedRun>;

/**
 * Starts Claude Code in a session of its own, so it outlives Kaiba. The goal goes to stdin, where it is
 * no option and no other user of the host can read it. Nobody can answer a permission prompt, so the
 * CLI denies whatever would ask for one. With `epicGate`, what it leaves behind ends with it.
 */
export function createClaudeStarter(env: Env, epicGate: string | null = null): RunStarter {
  return async ({ kind, folder, goal, sessionId, outputPath }) => {
    const command = findCommand("claude", env);
    // A relative folder on the PATH would be one of the checkout.
    if (!command || !isAbsolute(command)) throw new Error("`claude` is not on the PATH of Kaiba");
    const outputFile = outputPath === null ? null : openSync(outputPath, "wx", 0o600);
    try {
      const args = ["-p", "--permission-prompts", "none", "--session-id", sessionId];
      const start = epicGate ? trackedStart(epicGate, null, `${kind} run`, command, args) : { command, args };
      const child = spawn(start.command, start.args, {
        cwd: folder,
        env: { ...env } as NodeJS.ProcessEnv,
        shell: false,
        detached: true,
        // Without a login, Claude Code says so only on stdout.
        stdio: ["pipe", outputFile ?? "ignore", outputFile ?? "ignore"],
      });
      const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        // Also later, as an error without a listener would end Kaiba.
        child.on("error", () => reject(new Error("Claude Code did not start")));
      });
      // It can end before it reads everything.
      child.stdin?.on("error", () => {});
      // The assistant wrote the goal, and the user confirmed the card.
      child.stdin?.end(`/${kind} ${withOrigin("assistant", goal)}\n\n${INSTRUCTION}\n`);
      child.unref();
      return { pid: child.pid ?? null, exited };
    } finally {
      // The run has its own copy.
      if (outputFile !== null) closeSync(outputFile);
    }
  };
}

/**
 * When a process started, in ticks since the boot of the host, or null when it has ended. A PID can
 * belong to another process by now, and only this time tells.
 */
export function processStartTime(procDir: string, pid: number): string | null {
  let stat: string;
  try {
    stat = readFileSync(join(procDir, `${pid}`, "stat"), "utf8");
  } catch {
    return null;
  }
  // The name can itself contain spaces and parentheses.
  const fields = stat.slice(stat.lastIndexOf(")") + 1).trim().split(" ");
  return fields[0] === "Z" || fields[0] === "X" ? null : (fields[19] ?? null);
}

/** The end of what a run wrote, without secrets and colors. */
export function readOutputTail(path: string): string {
  let text: string;
  try {
    const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const { size } = fstatSync(file);
      const start = Math.max(0, size - TAIL_BYTES);
      const buffer = Buffer.alloc(size - start);
      text = buffer.toString("utf8", 0, readSync(file, buffer, 0, buffer.length, start));
      // A first line that is cut inside a secret no longer looks like one.
      if (start > 0) text = text.includes("\n") ? text.slice(text.indexOf("\n") + 1) : "";
    } finally {
      closeSync(file);
    }
  } catch {
    return "";
  }
  return redactSecrets(text.replace(/\u001b\[[0-9;]*m/g, "")).trim().slice(-MAX_TAIL_CHARS);
}
