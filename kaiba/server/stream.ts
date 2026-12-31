import type { Context } from "hono";
import {
  STREAM_HEARTBEAT_MS,
  type StreamEvents,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import type { KaibaDb, StoredEventRow } from "./db.ts";
import { worldStateKey } from "./world.ts";

export const STREAM_HEADERS: Readonly<Record<string, string>> = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  "X-Accel-Buffering": "no",
};

interface StreamClient {
  sendFrame(frame: string): void;
  sendWorldFrame(frame: string): void;
  sendEventRow(row: StoredEventRow): void;
}

export interface StreamHub {
  publishEvents(rows: readonly StoredEventRow[]): void;
  publishEpicChanged(epicId: string, lastSeq: number): void;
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

function parseLastEventId(header: string | undefined): number | null {
  if (header === undefined) return null;
  const trimmed = header.trim();
  if (!/^\d{1,15}$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const DEFAULT_REPLAY_BATCH_SIZE = 1_000;

export function createStreamHub(): StreamHub {
  const clients = new Set<StreamClient>();
  const closers = new Set<() => void>();
  let lastWorldKey: string | null = null;
  let worldBroadcastVersion = 0;

  const broadcast = (frame: string) => {
    for (const client of clients) client.sendFrame(frame);
  };

  return {
    publishEvents(rows) {
      for (const row of rows) {
        for (const client of clients) client.sendEventRow(row);
      }
    },

    publishEpicChanged(epicId, lastSeq) {
      broadcast(formatSseFrame("epic.changed", { epic_id: epicId, last_seq: lastSeq }));
    },

    publishWorld(snapshot) {
      // Do not cache snapshots while zero clients are connected.
      if (clients.size === 0) return;
      const key = worldStateKey(snapshot);
      if (key === lastWorldKey) return;
      lastWorldKey = key;
      worldBroadcastVersion += 1;
      const frame = formatSseFrame("world", snapshot);
      for (const client of clients) client.sendWorldFrame(frame);
    },

    clientCount() {
      return clients.size;
    },

    closeAll() {
      for (const close of [...closers]) close();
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

      const resumeFrom = parseLastEventId(c.req.header("Last-Event-ID"));
      const batchSize = Math.max(1, Math.trunc(replayBatchSize));
      const encoder = new TextEncoder();
      let closed = false;
      let heartbeat: ReturnType<typeof setInterval> | null = null;
      let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
      let highWaterRowId = resumeFrom ?? db.getLatestEventRowId();
      let ready = false;
      let receivedBroadcastWorld = false;
      const pendingFrames: Array<{ rowId?: number; frame: string }> = [];

      const enqueue = (text: string): boolean => {
        if (closed || controller === null) return false;
        try {
          controller.enqueue(encoder.encode(text));
          return true;
        } catch {
          cleanup();
          return false;
        }
      };

      const client: StreamClient = {
        sendFrame(frame) {
          if (closed) return;
          if (!ready) {
            pendingFrames.push({ frame });
            return;
          }
          enqueue(frame);
        },
        sendWorldFrame(frame) {
          if (closed) return;
          receivedBroadcastWorld = true;
          if (!ready) {
            pendingFrames.push({ frame });
            return;
          }
          enqueue(frame);
        },
        sendEventRow(row) {
          if (closed) return;
          if (!ready) {
            pendingFrames.push({
              rowId: row.id,
              frame: formatSseFrame("epic.event", row.event, row.id),
            });
            return;
          }
          if (row.id <= highWaterRowId) return;
          highWaterRowId = row.id;
          enqueue(formatSseFrame("epic.event", row.event, row.id));
        },
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        clients.delete(client);
        closers.delete(forceClose);
        if (clients.size === 0) {
          lastWorldKey = null;
        }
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

          clients.add(client);
          closers.add(forceClose);
          c.req.raw.signal.addEventListener("abort", forceClose, { once: true });

          // Replay every missed row in bounded batches before going live.
          if (resumeFrom !== null) {
            let cursor = resumeFrom;
            while (!closed) {
              const missed = db.getEventsAfterRowId(cursor, batchSize);
              for (const row of missed) {
                if (closed) return;
                if (row.id > highWaterRowId) highWaterRowId = row.id;
                if (!enqueue(formatSseFrame("epic.event", row.event, row.id))) return;
                cursor = row.id;
              }
              if (missed.length < batchSize) break;
            }
          }

          ready = true;
          for (const item of pendingFrames) {
            if (closed) return;
            if (item.rowId !== undefined) {
              if (item.rowId <= highWaterRowId) continue;
              highWaterRowId = item.rowId;
            }
            if (!enqueue(item.frame)) return;
          }
          pendingFrames.length = 0;

          // Keep the connection alive well under proxy and client silence thresholds.
          const interval = Math.max(100, Math.min(heartbeatMs, STREAM_HEARTBEAT_MS));
          heartbeat = setInterval(() => {
            enqueue(": heartbeat\n\n");
          }, interval);

          // Always read a fresh world snapshot on connect; drop it if a newer broadcast won the race.
          const versionBefore = worldBroadcastVersion;
          const sendInitialWorld = async () => {
            try {
              const world = await getWorld();
              if (closed || receivedBroadcastWorld || worldBroadcastVersion !== versionBefore) {
                return;
              }
              if (clients.size > 0 && lastWorldKey === null) {
                lastWorldKey = worldStateKey(world);
              }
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
