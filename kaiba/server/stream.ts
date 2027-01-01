import type { Context } from "hono";
import {
  STREAM_HEARTBEAT_MS,
  type StreamEvents,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import type { KaibaDb, StoredEventRow } from "./db.ts";
import { parseBoundedInt } from "./fs-util.ts";
import { worldStateKey } from "./world.ts";

export const STREAM_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

/** Sends a frame to one client. An `epic.event` frame has the ID of its row. */
type Deliver = (frame: string, rowId?: number) => void;

export interface StreamHub {
  publishEvents(rows: readonly StoredEventRow[]): void;
  publishEpicChanged(epicId: string, lastSeq: number): void;
  publishWaitsChanged(epicId: string): void;
  publishWorld(snapshot: WorldSnapshot): void;
  createResponse(
    c: Context<{ Bindings: { server?: Bun.Server<undefined> } }>,
    options: {
      readonly db: KaibaDb;
      readonly getWorld: () => Promise<WorldSnapshot>;
      readonly heartbeatMs?: number;
      readonly replayBatchSize?: number;
    },
  ): Response;
  clientCount(): number;
  closeAll(): void;
}

export function formatSseFrame<K extends keyof StreamEvents>(
  event: K,
  data: StreamEvents[K],
  id?: number,
): string {
  const idLine = id === undefined ? "" : `id: ${id}\n`;
  return `${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

const eventFrame = (row: StoredEventRow) => formatSseFrame("epic.event", row.event, row.id);

const DEFAULT_REPLAY_BATCH_SIZE = 1_000;

export function createStreamHub(): StreamHub {
  /** Every open stream with the function that closes it. */
  const clients = new Map<Deliver, () => void>();
  let lastWorldKey: string | null = null;
  let worldBroadcastVersion = 0;

  const broadcast: Deliver = (frame, rowId) => {
    for (const deliver of clients.keys()) deliver(frame, rowId);
  };

  return {
    publishEvents(rows) {
      if (clients.size === 0) return;
      for (const row of rows) broadcast(eventFrame(row), row.id);
    },

    publishEpicChanged(epicId, lastSeq) {
      broadcast(formatSseFrame("epic.changed", { epic_id: epicId, last_seq: lastSeq }));
    },

    publishWaitsChanged(epicId) {
      broadcast(formatSseFrame("waits.changed", { epic_id: epicId }));
    },

    publishWorld(snapshot) {
      // Do not cache snapshots while zero clients are connected.
      if (clients.size === 0) return;
      const key = worldStateKey(snapshot);
      if (key === lastWorldKey) return;
      lastWorldKey = key;
      worldBroadcastVersion += 1;
      broadcast(formatSseFrame("world", snapshot));
    },

    clientCount() {
      return clients.size;
    },

    closeAll() {
      for (const close of [...clients.values()]) close();
    },

    createResponse(
      c,
      {
        db,
        getWorld,
        heartbeatMs = STREAM_HEARTBEAT_MS,
        replayBatchSize = DEFAULT_REPLAY_BATCH_SIZE,
      },
    ) {
      if (c.req.method === "HEAD") {
        return c.body(null, 200, { ...STREAM_HEADERS });
      }

      // Disable Bun's default 10s idle timeout on this SSE connection.
      c.env?.server?.timeout(c.req.raw, 0);

      const lastEventId = c.req.header("Last-Event-ID")?.trim() ?? "";
      const resumeFrom = parseBoundedInt(lastEventId, 0, Number.MAX_SAFE_INTEGER);
      const batchSize = Math.max(1, Math.trunc(replayBatchSize));
      const encoder = new TextEncoder();
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      let highWaterRowId = resumeFrom ?? db.getLatestEventRowId();
      let ready = false;
      const pendingFrames: Array<Parameters<Deliver>> = [];

      const enqueue = (text: string) => {
        if (closed) return;
        try {
          controller?.enqueue(encoder.encode(text));
        } catch {
          cleanup();
        }
      };

      /** Sends each row at most once, also when a replay and a broadcast both have it. */
      const send: Deliver = (frame, rowId) => {
        if (rowId !== undefined) {
          if (rowId <= highWaterRowId) return;
          highWaterRowId = rowId;
        }
        enqueue(frame);
      };

      const deliver: Deliver = (frame, rowId) => {
        if (closed) return;
        if (ready) send(frame, rowId);
        else pendingFrames.push([frame, rowId]);
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clients.delete(deliver);
        if (clients.size === 0) lastWorldKey = null;
        if (heartbeat !== null) {
          clearInterval(heartbeat);
          heartbeat = null;
        }
        c.req.raw.signal.removeEventListener("abort", forceClose);
      };

      const forceClose = () => {
        cleanup();
        try {
          controller?.close();
        } catch {
          // Stream already closed.
        }
      };

      const stream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          controller = ctrl;
          if (c.req.raw.signal.aborted) {
            forceClose();
            return;
          }

          const versionBefore = worldBroadcastVersion;
          clients.set(deliver, forceClose);
          c.req.raw.signal.addEventListener("abort", forceClose, { once: true });

          // Replay every missed row in bounded batches before going live.
          if (resumeFrom !== null) {
            let cursor = resumeFrom;
            while (!closed) {
              const missed = db.getEventsAfterRowId(cursor, batchSize);
              for (const row of missed) {
                send(eventFrame(row), row.id);
                if (closed) return;
                cursor = row.id;
              }
              if (missed.length < batchSize) break;
            }
          }

          ready = true;
          for (const [frame, rowId] of pendingFrames.splice(0)) send(frame, rowId);
          if (closed) return;

          // Keep the connection alive well under proxy and client silence thresholds.
          const interval = Math.max(100, Math.min(heartbeatMs, STREAM_HEARTBEAT_MS));
          heartbeat = setInterval(() => {
            enqueue(": heartbeat\n\n");
          }, interval);

          // Always read a fresh world snapshot on connect; drop it if a newer broadcast won the race.
          const sendInitialWorld = async () => {
            try {
              const world = await getWorld();
              if (closed || worldBroadcastVersion !== versionBefore) return;
              lastWorldKey ??= worldStateKey(world);
              enqueue(formatSseFrame("world", world));
            } catch {
              // Keep stream open if world snapshot transiently fails.
            }
          };
          void sendInitialWorld();
        },
        cancel() {
          cleanup();
        },
      });

      return c.body(stream, 200, { ...STREAM_HEADERS });
    },
  };
}
