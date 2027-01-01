import type { AutopilotAction, AutopilotFallback, AutopilotStatus } from "../../src/shared/autopilot.ts";
import type { KaibaDb } from "../db.ts";
import { type Act, ACTS } from "./plan.ts";

const HOUR_MS = 60 * 60_000;
const KEEP_MS = 30 * 24 * HOUR_MS;
/** For so long, a model whose limit was used up is not tried again in the same thread. */
const MODEL_REST_MS = 24 * HOUR_MS;
const MAX_SHOWN = 1_000;
export const MAX_PER_EPIC_AND_HOUR = 6;
export const MAX_PER_DAY = 20;
export const MAX_FAILURES = 3;

// Without a reference to epics: a new ingest deletes the epic, and no action may happen again.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS autopilot_actions (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  epic_id TEXT NOT NULL,
  node TEXT,
  blocker_id TEXT NOT NULL,
  step INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  text TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL,
  is_dry INTEGER NOT NULL,
  acts TEXT NOT NULL,
  models TEXT NOT NULL,
  UNIQUE (epic_id, blocker_id, step, is_dry)
);
CREATE INDEX IF NOT EXISTS idx_autopilot_actions_created_at ON autopilot_actions (created_at);
CREATE INDEX IF NOT EXISTS idx_autopilot_actions_node ON autopilot_actions (epic_id, node);
`;

const COLUMNS = "id, epic_id, node, blocker_id, step, kind, target, text, reason, status, error, created_at";

/** What was done about one blocker. */
export interface Taken {
  readonly steps: ReadonlySet<number>;
  /** When the last step was, in milliseconds, or null. */
  readonly lastAt: number | null;
}

/** The last thing that was done for a node. */
export interface LastAction extends Pick<AutopilotAction, "blocker_id" | "kind" | "reason" | "created_at"> {
  /** What was done about that standstill until then, with this one. */
  readonly acts: ReadonlySet<Act>;
  /** When an agent or its coordinator last got a message about the node, or null. An alert is none. */
  readonly messaged_at: string | null;
}

/** What only the next plan needs. */
export interface ActionMemory {
  readonly acts: ReadonlySet<Act>;
  /** With a change of the model: the one before and the one after it. */
  readonly models: readonly AutopilotFallback[];
}

/**
 * Every action, stored before it is sent. A dry run has rows of its own: it goes by all of them, and the
 * real one ignores them, as nobody has got anything.
 */
export class ActionStore {
  readonly #db: KaibaDb["db"];
  readonly #now: () => number;

  constructor({ db }: Pick<KaibaDb, "db">, now: () => number) {
    this.#db = db;
    this.#now = now;
    db.exec(SCHEMA);
  }

  taken(epicId: string, blockerId: string, isDry: boolean): Taken {
    const rows = this.#db
      .query<{ step: number; created_at: string }, [string, string, number]>(
        "SELECT step, created_at FROM autopilot_actions WHERE epic_id = ? AND blocker_id = ? AND is_dry <= ?",
      )
      .all(epicId, blockerId, Number(isDry));
    return {
      steps: new Set(rows.map(({ step }) => step)),
      lastAt: rows.length > 0 ? Math.max(...rows.map(({ created_at }) => Date.parse(created_at))) : null,
    };
  }

  /** What was done last for a node, or for the coordinator when it is null. */
  lastOf(epicId: string, node: string | null, isDry: boolean): LastAction | null {
    const row = this.#db
      .query<Omit<LastAction, "acts"> & { acts: string }, [string, string | null, number]>(
        `SELECT blocker_id, kind, reason, created_at, acts,
           max(CASE WHEN kind != 'alert' THEN created_at END) OVER () AS messaged_at
         FROM autopilot_actions WHERE epic_id = ? AND node IS ? AND is_dry <= ? ORDER BY seq DESC LIMIT 1`,
      )
      .get(epicId, node, Number(isDry));
    return row && { ...row, acts: new Set(ACTS.filter((act) => row.acts.split(" ").includes(act))) };
  }

  /** When an agent or its coordinator last got a message about a node, in milliseconds, or null. */
  messagedAt(epicId: string, node: string): number | null {
    const row = this.#db
      .query<{ at: string | null }, [string, string]>(
        `SELECT max(created_at) AS at FROM autopilot_actions
         WHERE epic_id = ? AND node = ? AND is_dry = 0 AND kind != 'alert'`,
      )
      .get(epicId, node);
    return row?.at ? Date.parse(row.at) : null;
  }

  /** The models that a thread had lately, and whose limit was used up. */
  modelsOf(target: string, isDry: boolean): AutopilotFallback[] {
    return this.#db
      .query<{ models: string }, [string, number, string]>(
        `SELECT models FROM autopilot_actions
         WHERE target = ? AND is_dry <= ? AND created_at > ? AND kind = 'switch_model'`,
      )
      .all(target, Number(isDry), new Date(this.#now() - MODEL_REST_MS).toISOString())
      .flatMap(({ models }) => JSON.parse(models) as AutopilotFallback[]);
  }

  /** Whether the epic or the day has had enough. An alert does not count, as it reaches only the user. */
  isFull(epicId: string, isDry: boolean): boolean {
    const count = (ms: number, ofEpic: string | null) =>
      this.#db
        .query<{ n: number }, [string, number, string | null, string | null]>(
          `SELECT count(*) AS n FROM autopilot_actions
           WHERE created_at > ? AND is_dry <= ? AND kind != 'alert' AND (? IS NULL OR epic_id = ?)`,
        )
        .get(new Date(this.#now() - ms).toISOString(), Number(isDry), ofEpic, ofEpic)?.n ?? 0;
    return count(HOUR_MS, epicId) >= MAX_PER_EPIC_AND_HOUR || count(24 * HOUR_MS, null) >= MAX_PER_DAY;
  }

  /** Stores an action, or says why there can be none now. */
  claim(action: AutopilotAction, { acts, models }: ActionMemory): "full" | "taken" | null {
    const { id, epic_id, node, blocker_id, step, kind, target, text, reason, status, error, created_at } = action;
    const isDry = status === "dry_run";
    const store = this.#db.transaction((): "full" | "taken" | null => {
      if (kind !== "alert" && this.isFull(epic_id, isDry)) return "full";
      if (this.taken(epic_id, blocker_id, isDry).steps.has(step)) return "taken";
      this.#db
        .query(`INSERT INTO autopilot_actions (${COLUMNS}, is_dry, acts, models) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(
          ...[id, epic_id, node, blocker_id, step, kind, target, text, reason, status, error, created_at],
          ...[Number(isDry), [...acts].join(" "), JSON.stringify(models)],
        );
      return null;
    });
    // On the disk before it is sent: the usual setting can lose the last rows when the host loses its power.
    this.#db.exec("PRAGMA synchronous = FULL;");
    try {
      return store.immediate();
    } finally {
      this.#db.exec("PRAGMA synchronous = NORMAL;");
    }
  }

  settle(id: string, status: AutopilotStatus, error: string | null): void {
    this.#db.query("UPDATE autopilot_actions SET status = ?, error = ? WHERE id = ?").run(status, error, id);
  }

  /** Nobody knows whether those that were open at a restart arrived, so they count and are not sent again. */
  failOpen(error: string): void {
    this.#db.query("UPDATE autopilot_actions SET status = 'failed', error = ? WHERE status = 'claimed'").run(error);
  }

  /** The number of the last action. */
  last(): number {
    return this.#db.query<{ seq: number | null }, []>("SELECT max(seq) AS seq FROM autopilot_actions").get()?.seq ?? 0;
  }

  /** Whether the last ones after `seq` all failed, and are enough to stop. */
  isFailing(seq: number): boolean {
    const rows = this.#db
      .query<{ status: string }, [number, number]>(
        "SELECT status FROM autopilot_actions WHERE seq > ? AND is_dry = 0 AND kind != 'alert' ORDER BY seq DESC LIMIT ?",
      )
      .all(seq, MAX_FAILURES);
    return rows.length === MAX_FAILURES && rows.every(({ status }) => status === "failed");
  }

  /** The latest first, for 30 days. */
  list(): AutopilotAction[] {
    return this.#db
      .query<AutopilotAction, [string, number]>(
        `SELECT ${COLUMNS} FROM autopilot_actions WHERE created_at > ? ORDER BY seq DESC LIMIT ?`,
      )
      .all(this.#oldest(), MAX_SHOWN);
  }

  /** Empties what is older. That it happened stays, as its blocker can still be there. */
  forget(): void {
    this.#db
      .query("UPDATE autopilot_actions SET text = '', reason = '', error = NULL WHERE created_at <= ? AND (text != '' OR reason != '')")
      .run(this.#oldest());
  }

  #oldest(): string {
    return new Date(this.#now() - KEEP_MS).toISOString();
  }
}
