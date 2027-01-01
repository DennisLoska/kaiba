import type { RefreshResponse } from "../src/shared/contracts.ts";
import type { KaibaDb } from "./db.ts";
import type { LiveIngestor } from "./ingestor.ts";
import type { SessionService } from "./sessions/service.ts";
import type { StreamHub } from "./stream.ts";
import type { Truth } from "./truth/index.ts";
import type { WaitTracker } from "./waits/tracker.ts";

/** Nothing is read again before that. It keeps a viewer from using up the limit of GitHub. */
const MIN_INTERVAL_MS = 5_000;

export interface RefresherOptions {
  readonly db: Pick<KaibaDb, "openEpicIds" | "getEpicMeta">;
  readonly ingestor: Pick<LiveIngestor, "pollOnce">;
  readonly sessions: Pick<SessionService, "forgetCheckouts">;
  readonly truth: Pick<Truth, "refreshNow">;
  readonly waits: Pick<WaitTracker, "refreshNow">;
  readonly streamHub: Pick<StreamHub, "publishEpicChanged">;
  readonly now?: () => number;
}

/** Reads everything again. Callers during that get the same one, and so do those shortly after it. */
export function createRefresher(options: RefresherOptions): () => Promise<RefreshResponse> {
  const { db, ingestor, sessions, truth, waits, streamHub, now = Date.now } = options;
  let last: { readonly at: number; readonly response: RefreshResponse } | null = null;
  let running: Promise<RefreshResponse> | null = null;

  const readAll = async (): Promise<RefreshResponse> => {
    const before = db.openEpicIds();
    // The first one can have begun before the call.
    await ingestor.pollOnce();
    await ingestor.pollOnce();
    sessions.forgetCheckouts();
    await truth.refreshNow();
    // After the truth, as it decides who waits.
    await waits.refreshNow();
    for (const epicId of new Set([...before, ...db.openEpicIds()])) {
      streamHub.publishEpicChanged(epicId, db.getEpicMeta(epicId)?.last_seq ?? 0);
    }
    const at = now();
    last = { at, response: { ok: true, refreshed_at: new Date(at).toISOString() } };
    return last.response;
  };

  return () => {
    if (running) return running;
    const age = last ? now() - last.at : Number.POSITIVE_INFINITY;
    if (last && age >= 0 && age < MIN_INTERVAL_MS) return Promise.resolve(last.response);
    running = readAll().finally(() => {
      running = null;
    });
    return running;
  };
}
