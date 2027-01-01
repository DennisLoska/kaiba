import { randomBytes, randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { ACTION_ID_PATTERN, type ActionState, type ActionView, type RunKind } from "../../src/shared/ai.ts";
import { asRecord } from "../sessions/adapter.ts";
import type { Env } from "../sessions/processes.ts";
import { redactSecrets } from "../sessions/redact.ts";
import { readPrivateFile, removeFile, writePrivateFile } from "./files.ts";
import { type Checked, checkGoal } from "./goal.ts";
import { type RepoDb, resolveRepo } from "./repos.ts";
import { createClaudeStarter, processStartTime, readOutputTail, type RunStarter } from "./runs.ts";

const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 100;
const MAX_FINISHED = 50;
const DEFAULT_MAX_RUNS = 3;

/** An action with its process. Only runs that were confirmed have a file, as `<id>.json`. */
interface ActionRecord extends ActionView {
  pid?: number;
  startTime?: string;
}

export type ActionAnswer =
  | { readonly status: 200; readonly action: ActionView }
  | { readonly status: 404 | 409 | 429; readonly error: string };

export interface ActionStore {
  /** Keeps a run for the user to confirm. Nothing starts. */
  propose(input: {
    readonly kind: RunKind;
    readonly repo: unknown;
    readonly goal: unknown;
  }): Promise<Checked<ActionView>>;
  get(id: string): ActionView | null;
  /** Starts what the server has stored under this ID, once. */
  confirm(id: string): Promise<ActionAnswer>;
  dismiss(id: string): ActionAnswer;
}

export interface ActionStoreOptions {
  readonly db: RepoDb;
  readonly env: Env;
  /** Where the records of the runs are, or null to keep them in memory. */
  readonly runsDir: string | null;
  readonly procDir: string;
  readonly epicGate?: string | null;
  readonly starter?: RunStarter;
  readonly now?: () => number;
  /** How many runs of Kaiba can be active at once. */
  readonly maxRuns?: number;
}

export function createActionStore(options: ActionStoreOptions): ActionStore {
  const { db, env, runsDir, procDir, now = Date.now, maxRuns = DEFAULT_MAX_RUNS } = options;
  const starter = options.starter ?? createClaudeStarter(env, options.epicGate);
  /** In the order in which they were proposed. */
  const actions = new Map<string, ActionRecord>();
  /** The runs that this process has started. It learns their end from the process itself. */
  const own = new Set<string>();
  for (const record of readRecords(runsDir)) actions.set(record.id, record);

  const pathOf = (id: string, extension: "json" | "log") =>
    runsDir === null ? null : join(runsDir, `${id}.${extension}`);

  const save = (record: ActionRecord): void => {
    const path = pathOf(record.id, "json");
    if (path) writePrivateFile(path, JSON.stringify(record));
  };

  /** A failure to save must not change what the page sees of a run that is already there. */
  const settle = (record: ActionRecord, state: ActionState, error?: string): void => {
    record.state = state;
    if (error) record.error = error;
    // To the end, so `prune` keeps those that changed last.
    actions.delete(record.id);
    actions.set(record.id, record);
    if (record.sessionId) {
      try {
        save(record);
      } catch (cause) {
        logError("the record of a run was not saved", cause);
      }
    }
    prune();
  };

  /** Deletes the oldest actions that are too many, with their files. */
  const prune = (): void => {
    const all = [...actions.values()];
    const pending = all.filter(({ state }) => state === "pending");
    const finished = all.filter(({ state }) => state !== "pending" && !isActive(state));
    const surplus = [...pending.slice(0, -MAX_PENDING), ...finished.slice(0, -MAX_FINISHED)];
    for (const { id, sessionId } of surplus) {
      actions.delete(id);
      own.delete(id);
      if (!sessionId) continue;
      for (const path of [pathOf(id, "json"), pathOf(id, "log")]) if (path) removeFile(path);
    }
  };

  /** Brings the states up to date that depend on the time or on a process of an earlier Kaiba. */
  const refresh = (): void => {
    for (const record of [...actions.values()]) {
      if (record.state === "pending" && now() >= Date.parse(record.expiresAt)) settle(record, "expired");
      if (isActive(record.state) && !own.has(record.id) && !isRunning(record, procDir)) settle(record, "ended");
    }
  };

  const find = (id: string): ActionRecord | undefined => {
    refresh();
    return actions.get(id);
  };

  /** The action when it still waits for the user, or the answer that says why it does not. */
  const takePending = (id: string): ActionRecord | Exclude<ActionAnswer, { status: 200 }> => {
    const record = find(id);
    if (!record) return { status: 404, error: "Kaiba does not know this action" };
    if (record.state === "pending") return record;
    return { status: 409, error: `This action no longer waits: it is ${record.state}` };
  };

  const start = async (record: ActionRecord): Promise<void> => {
    const { id, kind, folder, goal } = record;
    const sessionId = randomUUID();
    record.sessionId = sessionId;
    // Before the start, so a run that Kaiba could not count never starts.
    save(record);
    const { pid, exited } = await starter({ id, kind, folder, goal, sessionId, outputPath: pathOf(id, "log") });
    if (pid !== null) {
      record.pid = pid;
      record.startTime = processStartTime(procDir, pid) ?? undefined;
    }
    settle(record, "running");
    void exited.then((code) => {
      if (code === 0) return settle(record, "finished");
      const path = pathOf(id, "log");
      const end = code === null ? "A signal ended Claude Code." : `Claude Code ended with code ${code}.`;
      settle(record, "failed", `${end} ${path ? readOutputTail(path) : ""}`.trim());
    });
  };

  return {
    async propose({ kind, repo, goal }) {
      const text = checkGoal(goal);
      if (!text.ok) return text;
      const found = await resolveRepo(db, env, repo);
      if (!found.ok) return found;
      const record: ActionRecord = {
        id: randomBytes(16).toString("hex"),
        kind,
        ...found.value,
        goal: text.value,
        state: "pending",
        expiresAt: new Date(now() + PENDING_MS).toISOString(),
      };
      actions.set(record.id, record);
      prune();
      return { ok: true, value: toView(record) };
    },

    get(id) {
      const record = find(id);
      return record ? toView(record) : null;
    },

    async confirm(id) {
      const record = takePending(id);
      if ("status" in record) return record;
      const active = [...actions.values()].filter(({ state }) => isActive(state)).length;
      if (active >= maxRuns) {
        return { status: 429, error: `Kaiba already has ${active} active runs. Try again when one has ended` };
      }
      // Nothing waits between the checks and this line, so a second click finds the action used.
      record.state = "starting";
      own.add(id);
      try {
        const found = await resolveRepo(db, env, record.repo);
        if (!found.ok || found.value.folder !== record.folder) {
          const error = "The checkout of this repo has changed since the proposal";
          settle(record, "failed", error);
          return { status: 409, error };
        }
        await start(record);
      } catch (cause) {
        logError("a run did not start", cause);
        settle(record, "failed", safeMessage(cause));
      }
      return { status: 200, action: toView(record) };
    },

    dismiss(id) {
      const record = takePending(id);
      if ("status" in record) return record;
      settle(record, "dismissed");
      return { status: 200, action: toView(record) };
    },
  };
}

const isActive = (state: ActionState): boolean => state === "starting" || state === "running";

const safeMessage = (cause: unknown): string =>
  redactSecrets(cause instanceof Error ? cause.message : "The run did not start").slice(0, 300);

const logError = (what: string, cause: unknown): void => console.error(`kaiba: ${what}: ${safeMessage(cause)}`);

function isRunning({ pid, startTime }: ActionRecord, procDir: string): boolean {
  return pid !== undefined && startTime !== undefined && processStartTime(procDir, pid) === startTime;
}

/** Without the process, which is nothing for the page. */
function toView({ pid: _pid, startTime: _startTime, ...view }: ActionRecord): ActionView {
  return view;
}

/** The runs of an earlier Kaiba, oldest first. */
function readRecords(runsDir: string | null): ActionRecord[] {
  if (runsDir === null) return [];
  let names: string[];
  try {
    names = readdirSync(runsDir);
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json") && ACTION_ID_PATTERN.test(name.slice(0, -".json".length)))
    .flatMap((name) => {
      try {
        const record = parseRecord(JSON.parse(readPrivateFile(join(runsDir, name)) ?? ""));
        return `${record.id}.json` === name ? [record] : [];
      } catch {
        console.warn(`kaiba: the record ${name} of a run is not readable`);
        return [];
      }
    })
    .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
}

/** Throws for anything that `save` has not written. */
function parseRecord(value: unknown): ActionRecord {
  const record = asRecord(value);
  const fields = ["id", "kind", "repo", "folder", "goal", "state", "expiresAt", "sessionId"];
  if (!record || !fields.every((field) => typeof record[field] === "string")) throw new Error("Not a run");
  return record as unknown as ActionRecord;
}
