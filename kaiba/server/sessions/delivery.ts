import { randomUUID } from "node:crypto";
import type { SessionDelivery } from "../../src/shared/sessions.ts";
import { NotReadyError, type SessionAdapter, SendError } from "./adapter.ts";

const RETRY_MS = 2_000;
/** A message that arrives a day later would surprise the agent and its operator. */
const MAX_WAIT_MS = 12 * 60 * 60 * 1000;
/** A database can be busy and a file half-written, so only a lasting problem fails a message. */
const GRACE_MS = 60_000;
export const MAX_QUEUED = 20;
const MAX_FINISHED = 10;

interface Item {
  readonly text: string;
  readonly queuedAt: number;
  delivery: SessionDelivery;
  /** Since when sending is not possible, or null while it is. */
  blockedAt: number | null;
}

interface Lane {
  readonly adapter: SessionAdapter;
  readonly sessionId: string;
  readonly waiting: Item[];
  /** The one that is being sent and the finished ones, oldest first. */
  readonly started: Item[];
  pumping: boolean;
}

export interface DeliveryQueueOptions {
  readonly retryMs?: number;
  readonly now?: () => number;
}

/** Sends the messages of each session in order, one at a time. It lives in memory. */
export class DeliveryQueue {
  readonly #lanes = new Map<string, Lane>();
  readonly #stop = new AbortController();
  readonly #running = new Set<Promise<void>>();
  readonly #retryMs: number;
  readonly #now: () => number;
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor({ retryMs = RETRY_MS, now = Date.now }: DeliveryQueueOptions = {}) {
    this.#retryMs = retryMs;
    this.#now = now;
  }

  /** Null when the queue of the session is full. */
  add(key: string, adapter: SessionAdapter, sessionId: string, text: string): SessionDelivery | null {
    const lane: Lane = this.#lanes.get(key) ?? {
      adapter,
      sessionId,
      waiting: [],
      started: [],
      pumping: false,
    };
    if (lane.waiting.length >= MAX_QUEUED || this.#stop.signal.aborted) return null;
    this.#lanes.set(key, lane);
    const queuedAt = this.#now();
    const createdAt = new Date(queuedAt).toISOString();
    const delivery: SessionDelivery = { id: randomUUID(), status: "queued", createdAt, error: null };
    lane.waiting.push({ text, queuedAt, delivery, blockedAt: null });
    this.#pump(lane);
    return delivery;
  }

  list(key: string): SessionDelivery[] {
    const lane = this.#lanes.get(key);
    return lane ? [...lane.started, ...lane.waiting].map(({ delivery }) => delivery) : [];
  }

  /** Ends the agents that it has started, and drops what still waits. */
  async stop(): Promise<void> {
    this.#stop.abort();
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await Promise.all(this.#running);
  }

  #pump(lane: Lane): void {
    if (lane.pumping) return;
    lane.pumping = true;
    const run = this.#sendWaiting(lane)
      .catch((error) => console.error("kaiba: a delivery failed:", error))
      .finally(() => {
        lane.pumping = false;
        this.#running.delete(run);
        this.#retryLater();
      });
    this.#running.add(run);
  }

  #retryLater(): void {
    const waits = [...this.#lanes.values()].some(({ waiting }) => waiting.length > 0);
    if (!waits || this.#timer || this.#stop.signal.aborted) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      for (const lane of this.#lanes.values()) if (lane.waiting.length > 0) this.#pump(lane);
    }, this.#retryMs);
  }

  async #sendWaiting({ adapter, sessionId, waiting, started }: Lane): Promise<void> {
    const { signal } = this.#stop;
    while (!signal.aborted) {
      const [item] = waiting;
      if (!item) return;
      const start = (status: SessionDelivery["status"], error: string | null = null) => {
        item.delivery = { ...item.delivery, status, error };
        if (waiting[0] === item) {
          waiting.shift();
          started.push(item);
          if (started.length > MAX_FINISHED) started.shift();
        }
      };
      /** Whether the problem is new, so the message stays first in the queue for the next try. */
      const waitsOut = (): boolean => {
        item.blockedAt ??= this.#now();
        return this.#now() - item.blockedAt < GRACE_MS;
      };
      const { sendMode, sendReason } = await adapter.sendMode(sessionId);
      if (sendMode === "unsupported") {
        if (waitsOut()) return;
        start("failed", sendReason);
        continue;
      }
      // Checked last, so the time in which another process can take the session stays short.
      if (sendMode === "when-idle" && (await adapter.isHeld(sessionId)) !== false) {
        item.blockedAt = null;
        if (this.#now() - item.queuedAt < MAX_WAIT_MS) return;
        start("failed", "A process held the session for too long");
        continue;
      }
      if (signal.aborted) return;
      start("sending");
      try {
        await adapter.send(sessionId, item.text, signal);
        start("delivered");
      } catch (error) {
        if (error instanceof NotReadyError && waitsOut()) {
          started.pop();
          waiting.unshift(item);
          item.delivery = { ...item.delivery, status: "queued" };
          return;
        }
        if (!(error instanceof SendError)) console.error("kaiba: sending failed:", error);
        start("failed", error instanceof SendError ? error.message : "Sending failed");
      }
    }
  }
}
