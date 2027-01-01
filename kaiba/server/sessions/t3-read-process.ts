/**
 * Reads the threads of T3 Code. It runs as a process of its own, see `t3-reader.ts`, and never writes to
 * the database. Each line of its output is a `T3Thread`.
 */

import { Database } from "bun:sqlite";

/** Of the tables below. Another one can mean other things by the same names. */
export const T3_SCHEMA_VERSION = 2;
const BUSY_TIMEOUT_MS = 2_000;
/** A subagent can have its own ones. */
const MAX_DEPTH = 8;
/** The index of the runs that go on only serves a query with exactly these. */
const ACTIVE = "('queued', 'preparing', 'starting', 'running', 'waiting')";

export interface T3Pr {
  /** As `owner/repo`, in lower case. */
  readonly repo: string;
  readonly number: number;
  readonly url: string;
  readonly state: string | null;
  readonly checks: string | null;
  readonly mergedAt: string | null;
  readonly syncedAt: string | null;
}

export interface T3Question {
  readonly id: string;
  readonly askedAt: string;
  /** Empty when the agent asks for a permission. */
  readonly questions: unknown[];
}

/** The latest run of a thread. */
export interface T3Run {
  readonly status: string;
  readonly startedAt: string;
  readonly endedAt: string | null;
  /** Only when it has failed. */
  readonly failure: { readonly class: string | null; readonly resetAt: string | null } | null;
}

export interface T3Thread {
  readonly id: string;
  readonly title: string;
  readonly isSubagent: boolean;
  readonly worktree: string | null;
  readonly branch: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** The thread that started it. */
  readonly launchedFrom: string | null;
  readonly prs: readonly T3Pr[];
  /** Its sessions as `<provider>:<native ID>`, the latest first. */
  readonly natives: readonly string[];
  readonly run: T3Run | null;
  /** Since when a run of its own goes on. */
  readonly runningSince: string | null;
  /** When the latest run of its subagents that goes on began. */
  readonly subagentSince: string | null;
  /** The oldest open one. Only while its run goes on, as T3 Code never closes some of the others. */
  readonly question: T3Question | null;
}

interface ThreadRow {
  readonly thread_id: string;
  readonly title: string;
  readonly created_at: string;
  readonly updated_at: string;
  readonly fields: string;
}

interface RunRow {
  readonly run_id: string;
  readonly thread_id: string;
  readonly status: string;
  readonly requested_at: string;
  readonly started_at: string | null;
  readonly completed_at: string | null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const later = (a: string | null, b: string) => (a === null || Date.parse(b) > Date.parse(a) ? b : a);

/** The threads with a change since `since`, and those with one of `ids`. Subagents only by their ID. */
export function* readThreads(db: Database, since: string, ids: readonly string[]): Generator<T3Thread> {
  const version = db
    .query<{ schema_version: number }, []>(
      "SELECT schema_version FROM orchestration_v2_projection_metadata WHERE projection_name = 'thread-projections'",
    )
    .get()?.schema_version;
  if (version !== T3_SCHEMA_VERSION) throw new Error(`Its database has the unknown version ${version ?? "none"}`);

  const wanted = new Set(ids);
  const active = activeRuns(db);
  const questions = openQuestions(db);
  const latestRun = db.query<RunRow, [string]>(
    `SELECT run_id, thread_id, status, requested_at, completed_at,
       json_extract(payload_json, '$.startedAt') AS started_at
     FROM orchestration_v2_projection_runs WHERE thread_id = ? ORDER BY ordinal DESC LIMIT 1`,
  );
  const lastError = db.query<{ class: string | null; reset_at: unknown }, [string, string]>(
    `SELECT json_extract(payload_json, '$.failure.class') AS class,
       json_extract(payload_json, '$.failure.resetAt') AS reset_at
     FROM orchestration_v2_projection_turn_items
     WHERE type = 'error' AND status = 'failed' AND thread_id = ? AND run_id = ?
     ORDER BY updated_at DESC LIMIT 1`,
  );
  const natives = db.query<{ driver: string | null; native_id: string | null }, [string]>(
    `SELECT driver, json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id
     FROM orchestration_v2_projection_provider_threads WHERE thread_id = ?
     ORDER BY last_run_ordinal DESC, updated_at DESC`,
  );
  const threads = db.query<ThreadRow, [string, string]>(
    `SELECT thread_id, title, created_at, updated_at,
       json_extract(payload_json, '$.worktreePath', '$.branch', '$.launchedFrom.threadId',
         '$.lineage.parentThreadId', '$.lineage.relationshipToParent', '$.pullRequests') AS fields
     FROM orchestration_v2_projection_threads
     WHERE deleted_at IS NULL AND thread_id IN (
       -- Through the only index with the time, as the rows themselves are spread over the whole file.
       SELECT thread_id FROM orchestration_v2_projection_threads
       WHERE updated_at >= ? AND project_id IN (SELECT DISTINCT project_id FROM orchestration_v2_projection_threads)
       UNION SELECT value FROM json_each(?))`,
  );
  for (const row of threads.iterate(since, JSON.stringify(ids))) {
    const [worktree, branch, launchedFrom, parent, relation, prs] = JSON.parse(row.fields) as unknown[];
    const isSubagent = relation === "subagent";
    const id = row.thread_id;
    if (isSubagent && !wanted.has(id)) continue;
    const run = latestRun.get(id);
    const error = run?.status === "failed" ? lastError.get(id, run.run_id) : null;
    yield {
      id,
      title: row.title,
      isSubagent,
      worktree: text(worktree),
      branch: text(branch),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      launchedFrom: text(launchedFrom) ?? text(parent),
      prs: Array.isArray(prs) ? prs.flatMap(toPr) : [],
      natives: natives.all(id).flatMap(({ driver, native_id }) => (driver && native_id ? [`${driver}:${native_id}`] : [])),
      run: run && {
        status: run.status,
        startedAt: run.started_at ?? run.requested_at,
        endedAt: run.completed_at,
        failure: run.status === "failed" ? { class: error?.class ?? null, resetAt: text(error?.reset_at) } : null,
      },
      runningSince: active.own.get(id) ?? null,
      subagentSince: active.subagents.get(id) ?? null,
      question: questions.get(id) ?? null,
    };
  }
}

/** Since when each thread works, by its own runs and by those of its subagents. */
function activeRuns(db: Database) {
  const own = new Map<string, string>();
  const subagents = new Map<string, string>();
  const runs = db
    .query<Pick<RunRow, "thread_id" | "requested_at" | "started_at">, []>(
      `SELECT thread_id, requested_at, json_extract(payload_json, '$.startedAt') AS started_at
       FROM orchestration_v2_projection_runs WHERE status IN ${ACTIVE}`,
    )
    .all();
  const parents = db.query<{ thread_id: string }, [string]>(
    "SELECT thread_id FROM orchestration_v2_projection_subagents WHERE child_thread_id = ?",
  );
  for (const { thread_id, requested_at, started_at } of runs) {
    const start = started_at ?? requested_at;
    own.set(thread_id, later(own.get(thread_id) ?? null, start));
    const seen = new Set([thread_id]);
    let level = [thread_id];
    for (let depth = 0; depth < MAX_DEPTH && level.length > 0; depth += 1) {
      level = level.flatMap((id) => parents.all(id).map((row) => row.thread_id)).filter((id) => !seen.has(id));
      for (const id of level) {
        seen.add(id);
        subagents.set(id, later(subagents.get(id) ?? null, start));
      }
    }
  }
  return { own, subagents };
}

function openQuestions(db: Database): Map<string, T3Question> {
  const rows = db
    .query<{ thread_id: string; request: string; created_at: string; item: string | null }, []>(
      `SELECT r.thread_id, r.runtime_request_id AS request, r.created_at,
         (SELECT json_extract(i.payload_json, '$.questions') FROM orchestration_v2_projection_turn_items i
          WHERE i.node_id = r.node_id AND i.type = 'user_input_request' ORDER BY i.ordinal DESC LIMIT 1) AS item
       FROM orchestration_v2_projection_runtime_requests r
       JOIN orchestration_v2_projection_nodes n ON n.node_id = r.node_id
       JOIN orchestration_v2_projection_runs u ON u.run_id = n.run_id
       WHERE r.status = 'pending' AND u.status IN ${ACTIVE}
       ORDER BY r.created_at DESC`,
    )
    .all();
  return new Map(
    rows.map(({ thread_id, request, created_at, item }) => {
      const questions: unknown = item === null ? [] : JSON.parse(item);
      return [thread_id, { id: request, askedAt: created_at, questions: Array.isArray(questions) ? questions : [] }];
    }),
  );
}

function toPr(value: unknown): T3Pr[] {
  if (!isObject(value)) return [];
  const { repository, number, url, snapshot } = value;
  const repo = text(repository)?.toLowerCase();
  if (!repo || typeof number !== "number" || !text(url)) return [];
  const seen = isObject(snapshot) ? snapshot : {};
  return [
    {
      repo,
      number,
      url: url as string,
      state: text(seen.state),
      checks: text(seen.checksState),
      mergedAt: text(seen.mergedAt),
      syncedAt: text(seen.syncedAt),
    },
  ];
}

if (import.meta.main) {
  let db: Database | null = null;
  try {
    const { path, since, ids } = (await Bun.stdin.json()) as { path: string; since: string; ids: string[] };
    db = new Database(path, { readonly: true });
    db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS};`);
    // All queries see the same moment.
    db.exec("BEGIN");
    const writer = Bun.stdout.writer();
    for (const thread of readThreads(db, since, ids)) {
      writer.write(`${JSON.stringify(thread)}\n`);
    }
    await writer.end();
    db.exec("COMMIT");
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  } finally {
    db?.close(false);
  }
}
