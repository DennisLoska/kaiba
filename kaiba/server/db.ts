import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, existsSync } from "node:fs";
import { dirname, sep } from "node:path";
import type {
  EpicDetail,
  EpicEvent,
  EpicListItem,
  EpicState,
  EventPage,
  ExecutiveSummary,
  Handoff,
  Hazard,
  SummaryAsset,
} from "../src/shared/contracts.ts";
import { type LiveParts, toListItem } from "../src/shared/epic-list.ts";
import type { DeliveryStatus } from "../src/shared/sessions.ts";
import type { WaitMessage } from "../src/shared/waits.ts";
import { ensurePrivateDir, rejectSymlink } from "./fs-util.ts";

export interface IngestCursor {
  readonly path: string;
  readonly inode: number;
  readonly offset: number;
  readonly mtime_ms: number;
}

export interface StoredEventRow {
  readonly id: number;
  readonly event: EpicEvent;
}

/** An epic that was started from Kaiba, see `server/launches/`. */
export interface StoredLaunch {
  readonly draft_id: string;
  readonly project_id: string;
  readonly name: string;
  readonly created_at: string;
  readonly thread_id: string | null;
  readonly thread_url: string | null;
  readonly epic_id: string | null;
  readonly error: string | null;
  readonly retryable: boolean;
}

type LaunchRow = Omit<StoredLaunch, "retryable"> & { readonly retryable: number };

export interface StoredAsset {
  readonly sha256: string;
  readonly mime: SummaryAsset["mime"];
  readonly bytes: number;
}

type AssetRecord = StoredAsset & { readonly name: string };

export interface ReingestEpicPayload {
  readonly epicId: string;
  readonly sourceDir: string;
  readonly state: EpicState;
  readonly events: readonly EpicEvent[];
  readonly hazards: readonly Hazard[];
  readonly handoffs: readonly Handoff[];
  readonly summary: { readonly doc: ExecutiveSummary; readonly publishedAt: string } | null;
  readonly preserveExistingSummary?: boolean;
  readonly cursors: readonly IngestCursor[];
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS epics (
  epic_id TEXT PRIMARY KEY,
  repo TEXT NOT NULL,
  title TEXT NOT NULL,
  status TEXT NOT NULL,
  provenance TEXT NOT NULL,
  started_at TEXT,
  updated_at TEXT NOT NULL,
  closed_at TEXT,
  last_seq INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  source_dir TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS epic_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,
  event_json TEXT NOT NULL,
  UNIQUE (epic_id, seq)
);

CREATE TABLE IF NOT EXISTS epic_hazards (
  hazard_id TEXT PRIMARY KEY,
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE,
  status TEXT NOT NULL,
  severity TEXT NOT NULL,
  ts TEXT NOT NULL,
  hazard_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS epic_handoffs (
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE,
  issue TEXT NOT NULL,
  handoff_json TEXT NOT NULL,
  PRIMARY KEY (epic_id, issue)
);

CREATE TABLE IF NOT EXISTS executive_summaries (
  epic_id TEXT PRIMARY KEY REFERENCES epics ON DELETE CASCADE,
  summary_json TEXT NOT NULL,
  published_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS summary_assets (
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE,
  name TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (epic_id, name)
);

CREATE TABLE IF NOT EXISTS ingest_cursors (
  path TEXT PRIMARY KEY,
  inode INTEGER NOT NULL,
  offset INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL
);

-- Without a reference to epics: a new ingest deletes the epic, and no message may be sent again.
CREATE TABLE IF NOT EXISTS wait_messages (
  epic_id TEXT NOT NULL,
  node TEXT NOT NULL,
  wait_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  text TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  automatic INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  PRIMARY KEY (epic_id, node, wait_id)
);

-- Which names are one wait. The claim on a graphics card that shows it is gone when it ends.
CREATE TABLE IF NOT EXISTS wait_names (
  epic_id TEXT NOT NULL,
  node TEXT NOT NULL,
  name TEXT NOT NULL,
  wait_id TEXT NOT NULL,
  PRIMARY KEY (epic_id, node, name)
);

-- The last answer of GitHub about each repo, so that it also counts right after a restart.
CREATE TABLE IF NOT EXISTS github_answers (
  repo TEXT PRIMARY KEY,
  answer_json TEXT NOT NULL
);

-- Without a reference to epics, as a launch is before its epic.
CREATE TABLE IF NOT EXISTS epic_launches (
  draft_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  thread_id TEXT,
  thread_url TEXT,
  epic_id TEXT,
  error TEXT,
  retryable INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_epics_updated_at ON epics (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_epic_hazards_epic_id ON epic_hazards (epic_id);
`;

export class KaibaDb {
  readonly dbPath: string;
  readonly db: Database;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    const files = dbPath === ":memory:" ? [] : [dbPath, `${dbPath}-wal`, `${dbPath}-shm`];
    if (files.length > 0) ensurePrivateDir(dirname(dbPath));
    for (const file of files) rejectSymlink(file);

    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA_SQL);

    for (const file of files) {
      if (existsSync(file)) chmodSync(file, 0o600);
    }
  }

  close(): void {
    this.db.close(false);
  }

  ping(): boolean {
    try {
      // Read an actual table so corrupt or unreadable database pages fail health checks.
      this.db.query<{ ok: number }, []>("SELECT 1 AS ok FROM epics LIMIT 1").get();
      return true;
    } catch {
      return false;
    }
  }

  getCursor(filePath: string): IngestCursor | null {
    return this.db
      .query<IngestCursor, [string]>(
        "SELECT path, inode, offset, mtime_ms FROM ingest_cursors WHERE path = ?",
      )
      .get(filePath);
  }

  getEpicMeta(epicId: string): { last_seq: number; state: EpicState; source_dir: string } | null {
    const row = this.db
      .query<{ last_seq: number; state_json: string; source_dir: string }, [string]>(
        "SELECT last_seq, state_json, source_dir FROM epics WHERE epic_id = ?",
      )
      .get(epicId);
    if (!row) return null;
    const { state_json, ...meta } = row;
    return { ...meta, state: JSON.parse(state_json) as EpicState };
  }

  getLaunch(draftId: string): StoredLaunch | null {
    const row = this.db.query<LaunchRow, [string]>("SELECT * FROM epic_launches WHERE draft_id = ?").get(draftId);
    return row && { ...row, retryable: row.retryable === 1 };
  }

  /** The oldest first. */
  listLaunches(): StoredLaunch[] {
    return this.db
      .query<LaunchRow, []>("SELECT * FROM epic_launches ORDER BY created_at, rowid")
      .all()
      .map((row) => ({ ...row, retryable: row.retryable === 1 }));
  }

  saveLaunch(launch: StoredLaunch): void {
    const { draft_id, project_id, name, created_at, thread_id, thread_url, epic_id, error, retryable } = launch;
    this.db
      .query(
        `INSERT INTO epic_launches VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(draft_id) DO UPDATE SET project_id = excluded.project_id, name = excluded.name,
           created_at = excluded.created_at, thread_id = excluded.thread_id, thread_url = excluded.thread_url,
           epic_id = excluded.epic_id, error = excluded.error, retryable = excluded.retryable`,
      )
      .run(draft_id, project_id, name, created_at, thread_id, thread_url, epic_id, error, retryable ? 1 : 0);
  }

  deleteLaunch(draftId: string): boolean {
    return this.db.query("DELETE FROM epic_launches WHERE draft_id = ?").run(draftId).changes > 0;
  }

  /** The epics that record a thread of their orchestrator, the first started first. */
  orchestratorUrls(): { epic_id: string; url: string }[] {
    return this.db
      .query<{ epic_id: string; url: string }, []>(
        `SELECT epic_id, url FROM (SELECT epic_id, started_at, json_extract(state_json, '$.epic.orchestrator_url') AS url
           FROM epics) WHERE url IS NOT NULL ORDER BY started_at, epic_id`,
      )
      .all();
  }

  hasEpic(epicId: string): boolean {
    return this.db.query("SELECT 1 FROM epics WHERE epic_id = ?").get(epicId) !== null;
  }

  appendEpicEvents(
    sourceDir: string,
    state: EpicState,
    events: readonly EpicEvent[],
    cursor: IngestCursor,
  ): StoredEventRow[] {
    return this.write(() => {
      this.upsertEpicRow(sourceDir, state);
      const inserted = this.insertEventRows(events);
      this.upsertCursorRow(cursor);
      return inserted;
    });
  }

  /** Replaces everything stored for an epic, in one transaction. */
  reingestEpic(payload: ReingestEpicPayload): void {
    const { epicId, sourceDir, summary } = payload;
    this.write(() => {
      const previousDir = this.db
        .query<{ source_dir: string }, [string]>("SELECT source_dir FROM epics WHERE epic_id = ?")
        .get(epicId)?.source_dir;
      const preserved =
        summary === null && payload.preserveExistingSummary
          ? this.db
              .query<{ summary_json: string; published_at: string }, [string]>(
                "SELECT summary_json, published_at FROM executive_summaries WHERE epic_id = ?",
              )
              .get(epicId)
          : null;
      const preservedAssets = preserved ? this.listAssetRecords(epicId) : [];

      this.db.query("DELETE FROM epics WHERE epic_id = ?").run(epicId);

      // Clear all cursors under previous and current source directories so no stale cursor
      // survives a cascade delete.
      for (const dir of new Set([sourceDir, previousDir || sourceDir])) {
        const prefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
        this.db
          .query("DELETE FROM ingest_cursors WHERE substr(path, 1, length(?)) = ?")
          .run(prefix, prefix);
      }

      this.upsertEpicRow(sourceDir, payload.state);
      this.insertEventRows(payload.events);
      for (const hazard of payload.hazards) this.upsertHazardRow(hazard);
      for (const handoff of payload.handoffs) this.upsertHandoffRow(handoff);
      if (summary) {
        this.replaceSummaryRows(epicId, summary.doc, summary.publishedAt);
      } else if (preserved) {
        this.upsertSummaryRow(epicId, preserved.summary_json, preserved.published_at);
        this.insertAssetRows(epicId, preservedAssets);
      }
      for (const cursor of payload.cursors) this.upsertCursorRow(cursor);
    });
  }

  upsertHazards(
    epicId: string,
    hazards: readonly Hazard[],
    cursor: IngestCursor,
    replaceAll: boolean,
  ): void {
    this.write(() => {
      if (replaceAll) {
        this.db.query("DELETE FROM epic_hazards WHERE epic_id = ?").run(epicId);
      }
      for (const hazard of hazards) this.upsertHazardRow(hazard);
      this.upsertCursorRow(cursor);
    });
  }

  upsertHandoff(handoff: Handoff, cursor: IngestCursor): void {
    this.write(() => {
      this.upsertHandoffRow(handoff);
      this.upsertCursorRow(cursor);
    });
  }

  upsertSummary(
    epicId: string,
    summary: ExecutiveSummary,
    publishedAt: string,
    cursor: IngestCursor,
  ): void {
    this.write(() => {
      this.replaceSummaryRows(epicId, summary, publishedAt);
      this.upsertCursorRow(cursor);
    });
  }

  /** `live` adds what is not stored here, as it depends on the time and on other programs. */
  listEpics(live?: (state: EpicState) => LiveParts): EpicListItem[] {
    // Grouped by the column, because a hazard keeps the epic that first opened it.
    const hazards = Map.groupBy(
      this.db
        .query<{ epic_id: string; hazard_json: string }, []>(
          "SELECT epic_id, hazard_json FROM epic_hazards ORDER BY rowid ASC",
        )
        .all(),
      (row) => row.epic_id,
    );
    return this.epicRows("ORDER BY e.updated_at DESC, e.epic_id ASC").map((epic) =>
      toListItem(
        epic.state,
        (hazards.get(epic.epicId) ?? []).map((row) => JSON.parse(row.hazard_json) as Hazard),
        epic.hasSummary,
        live?.(epic.state),
      ),
    );
  }

  getEpicDetail(epicId: string): Pick<EpicDetail, "state" | "hazards" | "handoffs" | "has_summary"> | null {
    const [epic] = this.epicRows("WHERE e.epic_id = ?", epicId);
    if (!epic) return null;
    return {
      state: epic.state,
      hazards: this.jsonRows<Hazard>(
        "SELECT hazard_json AS json FROM epic_hazards WHERE epic_id = ? ORDER BY rowid ASC",
        epicId,
      ),
      handoffs: this.jsonRows<Handoff>(
        "SELECT handoff_json AS json FROM epic_handoffs WHERE epic_id = ? ORDER BY issue ASC",
        epicId,
      ),
      has_summary: epic.hasSummary,
    };
  }

  getEpicEvents(epicId: string, after: number, limit: number): EventPage | null {
    const epicRow = this.db
      .query<{ last_seq: number }, [string]>("SELECT last_seq FROM epics WHERE epic_id = ?")
      .get(epicId);
    if (!epicRow) return null;

    // One more than the page, to know if there is a next page.
    const events = this.jsonRows<EpicEvent>(
      `SELECT event_json AS json FROM epic_events
       WHERE epic_id = ? AND seq > ?
       ORDER BY seq ASC
       LIMIT ?`,
      epicId,
      after,
      limit + 1,
    );
    return {
      events: events.slice(0, limit),
      last_seq: epicRow.last_seq,
      has_more: events.length > limit,
    };
  }

  /** The stored events of an epic from `fromSeq` on, with the IDs of their rows. */
  getEpicEventRows(epicId: string, fromSeq: number): StoredEventRow[] {
    return this.db
      .query<{ id: number; event_json: string }, [string, number]>(
        "SELECT id, event_json FROM epic_events WHERE epic_id = ? AND seq >= ? ORDER BY seq ASC",
      )
      .all(epicId, fromSeq)
      .map((row) => ({ id: row.id, event: JSON.parse(row.event_json) as EpicEvent }));
  }

  epicRepos(): string[] {
    return this.db.query<{ repo: string }, []>("SELECT DISTINCT repo FROM epics").all().map(({ repo }) => repo);
  }

  /** Where the epics of a repo are, the latest first. */
  epicDirs(repo: string): string[] {
    return this.db
      .query<{ source_dir: string }, [string]>("SELECT source_dir FROM epics WHERE repo = ? ORDER BY updated_at DESC")
      .all(repo)
      .map(({ source_dir }) => source_dir);
  }

  /** The epics that are neither closed nor failed. */
  openEpicIds(): string[] {
    return this.db
      .query<{ epic_id: string }, []>(
        "SELECT epic_id FROM epics WHERE status NOT IN ('closed', 'failed') ORDER BY epic_id ASC",
      )
      .all()
      .map(({ epic_id }) => epic_id);
  }

  /**
   * Stores a message before it is sent. False when its wait already had one, whoever sent it and whatever
   * became of it, or when the node got one after `quietSince`. Nothing may be sent then.
   */
  claimWaitMessage(epicId: string, message: WaitMessage, quietSince?: string): boolean {
    const { node, wait_id, session_id, provider, text, sent_at, automatic, status, error } = message;
    return this.write(() => {
      const recent =
        quietSince !== undefined &&
        this.db
          .query("SELECT 1 FROM wait_messages WHERE epic_id = ? AND node = ? AND sent_at > ?")
          .get(epicId, node, quietSince) !== null;
      if (recent) return false;
      const { changes } = this.db
        .query(
          `INSERT INTO wait_messages (
             epic_id, node, wait_id, session_id, provider, text, sent_at, automatic, status, error
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(epic_id, node, wait_id) DO NOTHING`,
        )
        .run(epicId, node, wait_id, session_id, provider, text, sent_at, automatic ? 1 : 0, status, error);
      return changes === 1;
    });
  }

  setWaitMessageStatus(
    epicId: string,
    { node, wait_id }: Pick<WaitMessage, "node" | "wait_id">,
    status: DeliveryStatus,
    error: string | null,
  ): void {
    this.db
      .query("UPDATE wait_messages SET status = ?, error = ? WHERE epic_id = ? AND node = ? AND wait_id = ?")
      .run(status, error, epicId, node, wait_id);
  }

  /** The queue of messages is in memory, so nobody sends the open ones of an earlier run. */
  failOpenWaitMessages(error: string): void {
    this.db
      .query("UPDATE wait_messages SET status = 'failed', error = ? WHERE status IN ('queued', 'sending')")
      .run(error);
  }

  /** Stores that `name` is the wait `waitId`. */
  nameWait(epicId: string, node: string, name: string, waitId: string): void {
    this.db
      .query("INSERT OR REPLACE INTO wait_names (epic_id, node, name, wait_id) VALUES (?, ?, ?, ?)")
      .run(epicId, node, name, waitId);
  }

  waitNames(epicId: string): { node: string; name: string; wait_id: string }[] {
    return this.db
      .query<{ node: string; name: string; wait_id: string }, [string]>(
        "SELECT node, name, wait_id FROM wait_names WHERE epic_id = ?",
      )
      .all(epicId);
  }

  /** Every message to the agents of an epic, oldest first. */
  waitMessages(epicId: string): WaitMessage[] {
    return this.db
      .query<Omit<WaitMessage, "automatic"> & { automatic: number }, [string]>(
        `SELECT wait_id, node, session_id, provider, text, sent_at, automatic, status, error
         FROM wait_messages WHERE epic_id = ? ORDER BY sent_at ASC, rowid ASC`,
      )
      .all(epicId)
      .map((row) => ({ ...row, automatic: row.automatic === 1 }));
  }

  githubAnswers(): { repo: string; answer: string }[] {
    return this.db
      .query<{ repo: string; answer: string }, []>("SELECT repo, answer_json AS answer FROM github_answers")
      .all();
  }

  saveGithubAnswer(repo: string, answer: string): void {
    this.db.query("INSERT OR REPLACE INTO github_answers (repo, answer_json) VALUES (?, ?)").run(repo, answer);
  }

  getSummary(epicId: string): ExecutiveSummary | null {
    const [summary] = this.jsonRows<ExecutiveSummary>(
      "SELECT summary_json AS json FROM executive_summaries WHERE epic_id = ?",
      epicId,
    );
    return summary ?? null;
  }

  getAsset(epicId: string, name: string): StoredAsset | null {
    return this.db
      .query<StoredAsset, [string, string]>(
        "SELECT sha256, mime, bytes FROM summary_assets WHERE epic_id = ? AND name = ?",
      )
      .get(epicId, name);
  }

  listAssetRecords(epicId: string): AssetRecord[] {
    return this.db
      .query<AssetRecord, [string]>(
        "SELECT name, sha256, mime, bytes FROM summary_assets WHERE epic_id = ?",
      )
      .all(epicId);
  }

  getEventsAfterRowId(lastRowId: number, limit = 10_000): StoredEventRow[] {
    const rows = this.db
      .query<{ id: number; event_json: string }, [number, number]>(
        "SELECT id, event_json FROM epic_events WHERE id > ? ORDER BY id ASC LIMIT ?",
      )
      .all(lastRowId, limit);
    return rows.map((row) => ({ id: row.id, event: JSON.parse(row.event_json) as EpicEvent }));
  }

  getLatestEventRowId(): number {
    const row = this.db
      .query<{ max_id: number | null }, []>("SELECT MAX(id) AS max_id FROM epic_events")
      .get();
    return row?.max_id ?? 0;
  }

  /** Runs `change` in a transaction that takes the write lock at its start. */
  private write<T>(change: () => T): T {
    return this.db.transaction(change).immediate();
  }

  /** The documents that `sql` selects as `json`. */
  private jsonRows<T>(sql: string, ...params: SQLQueryBindings[]): T[] {
    return this.db
      .query<{ json: string }, SQLQueryBindings[]>(sql)
      .all(...params)
      .map((row) => JSON.parse(row.json) as T);
  }

  private epicRows(clause: string, ...params: string[]) {
    return this.db
      .query<{ epic_id: string; state_json: string; has_summary: number }, string[]>(
        `SELECT e.epic_id, e.state_json, s.epic_id IS NOT NULL AS has_summary
         FROM epics e
         LEFT JOIN executive_summaries s ON s.epic_id = e.epic_id
         ${clause}`,
      )
      .all(...params)
      .map((row) => ({
        epicId: row.epic_id,
        state: JSON.parse(row.state_json) as EpicState,
        hasSummary: row.has_summary === 1,
      }));
  }

  private insertEventRows(events: readonly EpicEvent[]): StoredEventRow[] {
    const insert = this.db.query<{ id: number }, [string, number, string, string, string]>(
      `INSERT INTO epic_events (epic_id, seq, ts, kind, event_json)
       VALUES (?, ?, ?, ?, ?)
       RETURNING id`,
    );
    return events.flatMap((event) => {
      const row = insert.get(event.epic_id, event.seq, event.ts, event.kind, JSON.stringify(event));
      return row ? [{ id: row.id, event }] : [];
    });
  }

  private insertAssetRows(epicId: string, assets: readonly AssetRecord[]): void {
    const insert = this.db.query(
      `INSERT INTO summary_assets (epic_id, name, sha256, mime, bytes)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const asset of assets) {
      insert.run(epicId, asset.name, asset.sha256, asset.mime, asset.bytes);
    }
  }

  private upsertEpicRow(sourceDir: string, state: EpicState): void {
    this.db
      .query(
        `INSERT INTO epics (
           epic_id, repo, title, status, provenance, started_at, updated_at, closed_at,
           last_seq, state_json, source_dir
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(epic_id) DO UPDATE SET
           repo = excluded.repo,
           title = excluded.title,
           status = excluded.status,
           provenance = excluded.provenance,
           started_at = excluded.started_at,
           updated_at = excluded.updated_at,
           closed_at = excluded.closed_at,
           last_seq = excluded.last_seq,
           state_json = excluded.state_json,
           source_dir = excluded.source_dir`,
      )
      .run(
        state.epic_id,
        state.epic.repo,
        state.epic.title,
        state.epic.status,
        state.epic.provenance,
        state.epic.started_at ?? null,
        state.updated_at,
        state.epic.closed_at ?? null,
        state.seq,
        JSON.stringify(state),
        sourceDir,
      );
  }

  /**
   * Uses ON CONFLICT DO UPDATE (never INSERT OR REPLACE) so SQLite preserves the original rowid
   * from when the hazard was first opened, keeping opened order intact.
   */
  private upsertHazardRow(hazard: Hazard): void {
    this.db
      .query(
        `INSERT INTO epic_hazards (hazard_id, epic_id, status, severity, ts, hazard_json)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(hazard_id) DO UPDATE SET
           status = excluded.status,
           severity = excluded.severity,
           ts = excluded.ts,
           hazard_json = excluded.hazard_json`,
      )
      .run(
        hazard.hazard_id,
        hazard.epic_id,
        hazard.status,
        hazard.severity,
        hazard.ts,
        JSON.stringify(hazard),
      );
  }

  private upsertHandoffRow(handoff: Handoff): void {
    this.db
      .query(
        `INSERT INTO epic_handoffs (epic_id, issue, handoff_json)
         VALUES (?, ?, ?)
         ON CONFLICT(epic_id, issue) DO UPDATE SET
           handoff_json = excluded.handoff_json`,
      )
      .run(handoff.epic_id, handoff.issue, JSON.stringify(handoff));
  }

  private replaceSummaryRows(epicId: string, summary: ExecutiveSummary, publishedAt: string): void {
    this.upsertSummaryRow(epicId, JSON.stringify(summary), publishedAt);
    this.db.query("DELETE FROM summary_assets WHERE epic_id = ?").run(epicId);
    this.insertAssetRows(epicId, summary.assets);
  }

  private upsertSummaryRow(epicId: string, summaryJson: string, publishedAt: string): void {
    this.db
      .query(
        `INSERT INTO executive_summaries (epic_id, summary_json, published_at)
         VALUES (?, ?, ?)
         ON CONFLICT(epic_id) DO UPDATE SET
           summary_json = excluded.summary_json,
           published_at = excluded.published_at`,
      )
      .run(epicId, summaryJson, publishedAt);
  }

  private upsertCursorRow(cursor: IngestCursor): void {
    this.db
      .query(
        `INSERT INTO ingest_cursors (path, inode, offset, mtime_ms)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           inode = excluded.inode,
           offset = excluded.offset,
           mtime_ms = excluded.mtime_ms`,
      )
      .run(cursor.path, cursor.inode, cursor.offset, cursor.mtime_ms);
  }
}
