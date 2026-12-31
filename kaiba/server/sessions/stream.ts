import type { Context } from "hono";
import { STREAM_HEARTBEAT_MS } from "../../src/shared/contracts.ts";
import type { SessionStreamEvents } from "../../src/shared/sessions.ts";
import { STREAM_HEADERS } from "../stream.ts";
import type { SessionService } from "./service.ts";

const POLL_MS = 1_000;
/** Frames that wait for a client that does not read. Until it does, the stream reads nothing new. */
const MAX_PENDING_FRAMES = 16;

export interface SessionStreams {
  open(c: Context<{ Bindings: { server?: Bun.Server<undefined> } }>, id: string): Response;
  closeAll(): void;
}

export function createSessionStreams(
  sessions: SessionService,
  { pollMs = POLL_MS, heartbeatMs = STREAM_HEARTBEAT_MS } = {},
): SessionStreams {
  const open = new Set<() => void>();
  return {
    closeAll() {
      for (const close of [...open]) close();
    },
    open(c, id) {
      if (c.req.method === "HEAD") return c.body(null, 200, { ...STREAM_HEADERS });
      // Disable Bun's idle timeout on this connection.
      c.env?.server?.timeout(c.req.raw, 0);
      const { signal } = c.req.raw;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let closed = false;
      let close = () => {};
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const encoder = new TextEncoder();
          close = () => {
            if (closed) return;
            closed = true;
            clearTimeout(timer);
            open.delete(close);
            signal.removeEventListener("abort", close);
            try {
              controller.close();
            } catch {
              // The client has already closed it.
            }
          };
          if (signal.aborted) {
            close();
            return;
          }
          open.add(close);
          signal.addEventListener("abort", close, { once: true });

          let lastSent = Date.now();
          const send = (text: string) => {
            if (closed) return;
            lastSent = Date.now();
            controller.enqueue(encoder.encode(text));
          };
          let cursor: unknown = null;
          let lastState = "";
          const poll = async () => {
            if ((controller.desiredSize ?? 0) > -MAX_PENDING_FRAMES) {
              const [tail, state] = await Promise.all([sessions.tail(id, cursor), sessions.state(id)]);
              if (closed) return;
              if (!tail || !state) {
                close();
                return;
              }
              cursor = tail.cursor;
              const { reset, entries } = tail;
              if (reset || entries.length > 0) send(frame("session.entries", { reset, entries }));
              const stateFrame = frame("session.state", state);
              if (stateFrame !== lastState) send(stateFrame);
              lastState = stateFrame;
              if (Date.now() - lastSent >= heartbeatMs) send(": heartbeat\n\n");
            }
            if (!closed) timer = setTimeout(tick, pollMs);
          };
          const tick = () => {
            poll().catch((error) => {
              console.error("kaiba: a session stream failed:", error);
              close();
            });
          };
          tick();
        },
        cancel: () => close(),
      });
      return c.body(stream, 200, { ...STREAM_HEADERS });
    },
  };
}

function frame<K extends keyof SessionStreamEvents>(event: K, data: SessionStreamEvents[K]): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
