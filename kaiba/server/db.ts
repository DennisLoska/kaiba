import { Database } from "bun:sqlite";
import { chmodSync, existsSync, lstatSync, mkdirSync } from "node:fs";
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
import { toListItem } from "../src/shared/epic-list.ts";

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

export interface StoredAsset {
  readonly sha256: string;
  readonly mime: SummaryAsset["mime"];
  readonly bytes: number;
}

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
  readonly staleCursorPaths?: readonly string[];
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

CREATE INDEX IF NOT EXISTS idx_epics_updated_at ON epics (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_epic_hazards_epic_id ON epic_hazards (epic_id);
`;

function rejectSymlink(filePath: string): void {
  try {
    const stat = lstatSync(filePath);
    if (stat.isSymbolicLink()) {
      throw new Error(`Refusing symlink at ${filePath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return;
    throw error;
  }
}

export class KaibaDb {
  readonly dbPath: string;
  readonly db: Database;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      const parentDir = dirname(dbPath);
      rejectSymlink(parentDir);
      mkdirSync(parentDir, { recursive: true, mode: 0o700 });
      rejectSymlink(parentDir);
      chmodSync(parentDir, 0o700);
      rejectSymlink(dbPath);
      rejectSymlink(`${dbPath}-wal`);
      rejectSymlink(`${dbPath}-shm`);
    }

    this.db = new Database(dbPath, { create: true });
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec(SCHEMA_SQL);

    if (dbPath !== ":memory:") {
      chmodSync(dbPath, 0o600);
      if (existsSync(`${dbPath}-wal`)) chmodSync(`${dbPath}-wal`, 0o600);
      if (existsSync(`${dbPath}-shm`)) chmodSync(`${dbPath}-shm`, 0o600);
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
    const row = this.db
      .query<IngestCursor, [string]>(
        "SELECT path, inode, offset, mtime_ms FROM ingest_cursors WHERE path = ?",
      )
      .get(filePath);
    return row ?? null;
  }

  getEpicMeta(epicId: string): { last_seq: number; state: EpicState; source_dir: string } | null {
    const row = this.db
      .query<{ last_seq: number; state_json: string; source_dir: string }, [string]>(
        "SELECT last_seq, state_json, source_dir FROM epics WHERE epic_id = ?",
      )
      .get(epicId);
    if (!row) return null;
    return {
      last_seq: row.last_seq,
      state: JSON.parse(row.state_json) as EpicState,
      source_dir: row.source_dir,
    };
  }

  hasEpic(epicId: string): boolean {
    const row = this.db
      .query<{ found: number }, [string]>("SELECT 1 AS found FROM epics WHERE epic_id = ?")
      .get(epicId);
    return row?.found === 1;
  }

  appendEpicEvents(
    sourceDir: string,
    state: EpicState,
    events: readonly EpicEvent[],
    cursor: IngestCursor,
  ): StoredEventRow[] {
    const inserted: StoredEventRow[] = [];
    const tx = this.db.transaction(() => {
      this.upsertEpicRow(sourceDir, state);
      const insertEvent = this.db.query<{ id: number }, [string, number, string, string, string]>(
        `INSERT INTO epic_events (epic_id, seq, ts, kind, event_json)
         VALUES (?, ?, ?, ?, ?)
         RETURNING id`,
      );
      for (const event of events) {
        const row = insertEvent.get(
          event.epic_id,
          event.seq,
          event.ts,
          event.kind,
          JSON.stringify(event),
        );
        if (row) inserted.push({ id: row.id, event });
      }
      this.upsertCursorRow(cursor);
    });
    tx.immediate();
    return inserted;
  }

  reingestEpic(payload: ReingestEpicPayload): StoredEventRow[] {
    const inserted: StoredEventRow[] = [];
    const tx = this.db.transaction(() => {
      const previousEpic = this.db
        .query<{ source_dir: string }, [string]>("SELECT source_dir FROM epics WHERE epic_id = ?")
        .get(payload.epicId);

      let preservedSummary: { summary_json: string; published_at: string } | null = null;
      let preservedAssets: Array<{
        name: string;
        sha256: string;
        mime: string;
        bytes: number;
      }> = [];
      if (payload.summary === null && payload.preserveExistingSummary) {
        preservedSummary =
          this.db
            .query<{ summary_json: string; published_at: string }, [string]>(
              "SELECT summary_json, published_at FROM executive_summaries WHERE epic_id = ?",
            )
            .get(payload.epicId) ?? null;
        if (preservedSummary !== null) {
          preservedAssets = this.db
            .query<{ name: string; sha256: string; mime: string; bytes: number }, [string]>(
              "SELECT name, sha256, mime, bytes FROM summary_assets WHERE epic_id = ?",
            )
            .all(payload.epicId);
        }
      }

      this.db.query("DELETE FROM epics WHERE epic_id = ?").run(payload.epicId);

      // Clear all cursors under previous and current source directories so no stale cursor
      // survives a cascade delete.
      const dirsToClear = new Set<string>([payload.sourceDir]);
      if (previousEpic?.source_dir) dirsToClear.add(previousEpic.source_dir);
      const deleteUnderDir = this.db.query(
        "DELETE FROM ingest_cursors WHERE substr(path, 1, length(?)) = ?",
      );
      for (const dir of dirsToClear) {
        const prefix = dir.endsWith(sep) ? dir : `${dir}${sep}`;
        deleteUnderDir.run(prefix, prefix);
      }

      if (payload.staleCursorPaths) {
        const deleteCursor = this.db.query("DELETE FROM ingest_cursors WHERE path = ?");
        for (const path of payload.staleCursorPaths) deleteCursor.run(path);
      }

      this.upsertEpicRow(payload.sourceDir, payload.state);

      const insertEvent = this.db.query<{ id: number }, [string, number, string, string, string]>(
        `INSERT INTO epic_events (epic_id, seq, ts, kind, event_json)
         VALUES (?, ?, ?, ?, ?)
         RETURNING id`,
      );
      for (const event of payload.events) {
        const row = insertEvent.get(
          event.epic_id,
          event.seq,
          event.ts,
          event.kind,
          JSON.stringify(event),
        );
        if (row) inserted.push({ id: row.id, event });
      }

      for (const hazard of payload.hazards) {
        this.upsertHazardRow(hazard);
      }

      for (const handoff of payload.handoffs) {
        this.upsertHandoffRow(handoff);
      }

      if (payload.summary) {
        this.replaceSummaryRows(payload.epicId, payload.summary.doc, payload.summary.publishedAt);
      } else if (preservedSummary) {
        this.db
          .query(
            `INSERT INTO executive_summaries (epic_id, summary_json, published_at)
             VALUES (?, ?, ?)`,
          )
          .run(payload.epicId, preservedSummary.summary_json, preservedSummary.published_at);
        const insertAsset = this.db.query(
          `INSERT INTO summary_assets (epic_id, name, sha256, mime, bytes)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const asset of preservedAssets) {
          insertAsset.run(payload.epicId, asset.name, asset.sha256, asset.mime, asset.bytes);
        }
      }

      for (const cursor of payload.cursors) {
        this.upsertCursorRow(cursor);
      }
    });
    tx.immediate();
    return inserted;
  }

  upsertHazards(
    epicId: string,
    hazards: readonly Hazard[],
    cursor: IngestCursor,
    replaceAll: boolean,
  ): void {
    const tx = this.db.transaction(() => {
      if (replaceAll) {
        this.db.query("DELETE FROM epic_hazards WHERE epic_id = ?").run(epicId);
      }
      for (const hazard of hazards) {
        this.upsertHazardRow(hazard);
      }
      this.upsertCursorRow(cursor);
    });
    tx.immediate();
  }

  upsertHandoff(handoff: Handoff, cursor: IngestCursor): void {
    const tx = this.db.transaction(() => {
      this.upsertHandoffRow(handoff);
      this.upsertCursorRow(cursor);
    });
    tx.immediate();
  }

  upsertSummary(
    epicId: string,
    summary: ExecutiveSummary,
    publishedAt: string,
    cursor: IngestCursor,
  ): void {
    const tx = this.db.transaction(() => {
      this.replaceSummaryRows(epicId, summary, publishedAt);
      this.upsertCursorRow(cursor);
    });
    tx.immediate();
  }

  listEpics(): EpicListItem[] {
    const epicRows = this.db
      .query<{ epic_id: string; state_json: string; has_summary: number }, []>(
        `SELECT e.epic_id, e.state_json,
                CASE WHEN s.epic_id IS NOT NULL THEN 1 ELSE 0 END AS has_summary
         FROM epics e
         LEFT JOIN executive_summaries s ON s.epic_id = e.epic_id
         ORDER BY e.updated_at DESC, e.epic_id ASC`,
      )
      .all();

    const hazardRows = this.db
      .query<{ epic_id: string; hazard_json: string }, []>(
        "SELECT epic_id, hazard_json FROM epic_hazards ORDER BY rowid ASC",
      )
      .all();

    const hazardsByEpic = new Map<string, Hazard[]>();
    for (const row of hazardRows) {
      let list = hazardsByEpic.get(row.epic_id);
      if (!list) {
        list = [];
        hazardsByEpic.set(row.epic_id, list);
      }
      list.push(JSON.parse(row.hazard_json) as Hazard);
    }

    return epicRows.map((row) => {
      const state = JSON.parse(row.state_json) as EpicState;
      const hazards = hazardsByEpic.get(row.epic_id) ?? [];
      return toListItem(state, hazards, row.has_summary === 1);
    });
  }

  getEpicDetail(epicId: string): EpicDetail | null {
    const row = this.db
      .query<{ state_json: string; has_summary: number }, [string]>(
        `SELECT e.state_json,
                CASE WHEN s.epic_id IS NOT NULL THEN 1 ELSE 0 END AS has_summary
         FROM epics e
         LEFT JOIN executive_summaries s ON s.epic_id = e.epic_id
         WHERE e.epic_id = ?`,
      )
      .get(epicId);
    if (!row) return null;

    const hazards = this.db
      .query<{ hazard_json: string }, [string]>(
        "SELECT hazard_json FROM epic_hazards WHERE epic_id = ? ORDER BY rowid ASC",
      )
      .all(epicId)
      .map((r) => JSON.parse(r.hazard_json) as Hazard);

    const handoffs = this.db
      .query<{ handoff_json: string }, [string]>(
        "SELECT handoff_json FROM epic_handoffs WHERE epic_id = ? ORDER BY issue ASC",
      )
      .all(epicId)
      .map((r) => JSON.parse(r.handoff_json) as Handoff);

    return {
      state: JSON.parse(row.state_json) as EpicState,
      hazards,
      handoffs,
      has_summary: row.has_summary === 1,
    };
  }

  getEpicEvents(epicId: string, after: number, limit: number): EventPage | null {
    const epicRow = this.db
      .query<{ last_seq: number }, [string]>("SELECT last_seq FROM epics WHERE epic_id = ?")
      .get(epicId);
    if (!epicRow) return null;

    const rows = this.db
      .query<{ event_json: string }, [string, number, number]>(
        `SELECT event_json FROM epic_events
         WHERE epic_id = ? AND seq > ?
         ORDER BY seq ASC
         LIMIT ?`,
      )
      .all(epicId, after, limit + 1);

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    return {
      events: pageRows.map((r) => JSON.parse(r.event_json) as EpicEvent),
      last_seq: epicRow.last_seq,
      has_more: hasMore,
    };
  }

  getSummary(epicId: string): ExecutiveSummary | null {
    const row = this.db
      .query<{ summary_json: string }, [string]>(
        "SELECT summary_json FROM executive_summaries WHERE epic_id = ?",
      )
      .get(epicId);
    return row ? (JSON.parse(row.summary_json) as ExecutiveSummary) : null;
  }

  getAsset(epicId: string, name: string): StoredAsset | null {
    const row = this.db
      .query<StoredAsset, [string, string]>(
        "SELECT sha256, mime, bytes FROM summary_assets WHERE epic_id = ? AND name = ?",
      )
      .get(epicId, name);
    return row ?? null;
  }

  listAssetRecords(epicId: string): Array<StoredAsset & { readonly name: string }> {
    return this.db
      .query<StoredAsset & { readonly name: string }, [string]>(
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
    return rows.map((row) => ({
      id: row.id,
      event: JSON.parse(row.event_json) as EpicEvent,
    }));
  }

  getLatestEventRowId(): number {
    const row = this.db
      .query<{ max_id: number | null }, []>("SELECT MAX(id) AS max_id FROM epic_events")
      .get();
    return row?.max_id ?? 0;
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

  private replaceSummaryRows(
    epicId: string,
    summary: ExecutiveSummary,
    publishedAt: string,
  ): void {
    this.db
      .query(
        `INSERT INTO executive_summaries (epic_id, summary_json, published_at)
         VALUES (?, ?, ?)
         ON CONFLICT(epic_id) DO UPDATE SET
           summary_json = excluded.summary_json,
           published_at = excluded.published_at`,
      )
      .run(epicId, JSON.stringify(summary), publishedAt);

    this.db.query("DELETE FROM summary_assets WHERE epic_id = ?").run(epicId);
    const insertAsset = this.db.query(
      `INSERT INTO summary_assets (epic_id, name, sha256, mime, bytes)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const asset of summary.assets) {
      insertAsset.run(epicId, asset.name, asset.sha256, asset.mime, asset.bytes);
    }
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
