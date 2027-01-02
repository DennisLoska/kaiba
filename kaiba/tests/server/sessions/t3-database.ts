import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** The tables and the indexes of T3 Code that Kaiba reads. */
const SCHEMA = `
  CREATE TABLE orchestration_v2_projection_metadata (projection_name TEXT PRIMARY KEY, schema_version INTEGER NOT NULL);
  INSERT INTO orchestration_v2_projection_metadata VALUES ('thread-projections', 2);
  CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT, payload_json TEXT NOT NULL);
  CREATE INDEX threads_project_updated ON orchestration_v2_projection_threads(project_id, updated_at);
  CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
    ordinal INTEGER NOT NULL, status TEXT NOT NULL, requested_at TEXT NOT NULL, completed_at TEXT,
    payload_json TEXT NOT NULL);
  CREATE UNIQUE INDEX runs_thread_ordinal ON orchestration_v2_projection_runs(thread_id, ordinal);
  CREATE INDEX runs_recovery ON orchestration_v2_projection_runs(status, thread_id)
    WHERE status IN ('queued', 'preparing', 'starting', 'running', 'waiting');
  CREATE TABLE orchestration_v2_projection_nodes (node_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, run_id TEXT);
  CREATE TABLE orchestration_v2_projection_provider_threads (provider_thread_id TEXT PRIMARY KEY, thread_id TEXT,
    last_run_ordinal INTEGER, updated_at TEXT NOT NULL, payload_json TEXT NOT NULL, driver TEXT);
  CREATE INDEX provider_threads_thread ON orchestration_v2_projection_provider_threads(thread_id);
  CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL, node_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE INDEX requests_recovery ON orchestration_v2_projection_runtime_requests(thread_id) WHERE status = 'pending';
  CREATE TABLE orchestration_v2_projection_turn_items (turn_item_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
    run_id TEXT, node_id TEXT, ordinal INTEGER NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL,
    updated_at TEXT NOT NULL, payload_json TEXT NOT NULL);
  CREATE INDEX turn_items_node_ordinal ON orchestration_v2_projection_turn_items(node_id, ordinal);
  CREATE INDEX turn_items_failed_error ON orchestration_v2_projection_turn_items(thread_id, run_id, updated_at DESC)
    WHERE type = 'error' AND status = 'failed';
  CREATE TABLE orchestration_v2_projection_subagents (subagent_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
    child_thread_id TEXT);
  CREATE INDEX subagents_child ON orchestration_v2_projection_subagents(child_thread_id);
  CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL,
    role TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL);`;

const START = "2026-01-05T10:00:00.000Z";

interface ThreadFields {
  title?: string;
  createdAt?: string;
  updatedAt?: string;
  worktree?: string | null;
  branch?: string | null;
  launchedFrom?: string;
  /** The thread that it is a subagent of. */
  subagentOf?: string;
  prs?: unknown[];
  /** As `<driver>:<native ID>`, the latest last. */
  natives?: string[];
  /** What the next turn runs with. */
  modelSelection?: { instanceId: string; model: string };
}

interface RunFields {
  status?: string;
  startedAt?: string;
  endedAt?: string | null;
  /** The `failure` of its last error. */
  failure?: unknown;
}

/** `statev2.sqlite` in `dir`, as T3 Code writes it. */
export class T3Database {
  readonly path: string;
  readonly db: Database;
  #ids = 0;

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, "statev2.sqlite");
    this.db = new Database(this.path, { create: true });
    this.db.exec("PRAGMA synchronous = OFF;");
    this.db.exec(SCHEMA);
  }

  #insert(table: string, ...values: unknown[]): void {
    const marks = values.map(() => "?").join(", ");
    this.db
      .query(`INSERT OR REPLACE INTO orchestration_v2_projection_${table} VALUES (${marks})`)
      .run(...(values as string[]));
  }

  thread(id: string, fields: ThreadFields = {}): this {
    const { title = id, createdAt = START, updatedAt = START, launchedFrom, subagentOf } = fields;
    const payload = {
      worktreePath: fields.worktree ?? null,
      branch: fields.branch ?? null,
      launchedFrom: launchedFrom ? { threadId: launchedFrom } : null,
      lineage: { parentThreadId: subagentOf ?? null, relationshipToParent: subagentOf ? "subagent" : null },
      pullRequests: fields.prs ?? [],
      ...(fields.modelSelection ? { modelSelection: fields.modelSelection } : {}),
    };
    this.#insert("threads", id, "project", title, createdAt, updatedAt, null, JSON.stringify(payload));
    if (subagentOf) this.#insert("subagents", `sub:${id}`, subagentOf, id);
    for (const [index, native] of (fields.natives ?? []).entries()) {
      const [driver = "", nativeId] = native.split(":");
      const ref = JSON.stringify({ nativeThreadRef: { nativeId } });
      this.#insert("provider_threads", `${id}:${native}`, id, index + 1, updatedAt, ref, driver);
    }
    return this;
  }

  /** A new run of the thread, after all others. It gives the ID of the run. */
  run(threadId: string, { status = "running", startedAt = START, endedAt = null, failure }: RunFields = {}): string {
    const row = this.db
      .query<{ n: number }, [string]>("SELECT count(*) AS n FROM orchestration_v2_projection_runs WHERE thread_id = ?")
      .get(threadId);
    const ordinal = (row?.n ?? 0) + 1;
    const id = `run:${threadId}:${ordinal}`;
    this.#insert("runs", id, threadId, ordinal, status, startedAt, endedAt, JSON.stringify({ startedAt }));
    if (failure !== undefined) {
      const error = JSON.stringify({ type: "error", failure });
      this.#insert("turn_items", `error:${id}`, threadId, id, null, 9, "error", "failed", endedAt ?? startedAt, error);
    }
    return id;
  }

  endRun(id: string, endedAt: string, status = "completed"): void {
    this.db
      .query("UPDATE orchestration_v2_projection_runs SET status = ?, completed_at = ? WHERE run_id = ?")
      .run(status, endedAt, id);
  }

  /** An open question in a run. Without `questions`, the agent asks for a permission. */
  ask(threadId: string, runId: string, askedAt: string, questions?: unknown[]): string {
    this.#ids += 1;
    const [request, node] = [`request:${this.#ids}`, `node:${this.#ids}`];
    this.#insert("nodes", node, threadId, runId);
    this.#insert("runtime_requests", request, threadId, node, questions ? "user_input" : "command", "pending", askedAt);
    if (questions) {
      const item = JSON.stringify({ type: "user_input_request", questions });
      this.#insert("turn_items", `item:${this.#ids}`, threadId, runId, node, 1, "user_input_request", "waiting", askedAt, item);
    }
    return request;
  }

  message(id: string, threadId: string, role: string, createdAt: string, text: string): this {
    this.#insert("messages", id, threadId, role, createdAt, JSON.stringify({ text }));
    return this;
  }

  close(): void {
    this.db.close();
  }
}
