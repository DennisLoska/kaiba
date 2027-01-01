import { randomUUID } from "node:crypto";
import type { DeliveryStatus, SessionDelivery, SessionState } from "../../src/shared/sessions.ts";
import { NotReadyError, type SessionAdapter, SendError } from "./adapter.ts";

const RETRY_MS = 2_000;
/** A message that arrives a day later would surprise the agent and its operator. */
const MAX_WAIT_MS = 12 * 60 * 60 * 1000;
/** A database can be busy and a file half-written, so only a lasting problem fails a message. */
const GRACE_MS = 60_000;
export const MAX_QUEUED = 20;
const MAX_FINISHED = 10;

const STOPPING = "Kaiba is stopping this turn";
const ENDED = "This turn has already ended.";
const HELD_BY_OTHER = "Another program runs this session. Stop it there.";
const NOTHING_RUNS = "No turn from Kaiba is running";

/** The delivery after the request, or why there is nothing to stop. */
export type InterruptResult = { delivery: SessionDelivery } | { refusal: string };

/** For a message that only makes sense while something lasts. */
export interface DeliveryWatch {
  /**
   * Reads again what `isWanted` goes by. It runs when the message could be sent now, and says whether that
   * could be read. If not, the message waits.
   */
  readonly refresh?: () => Promise<boolean>;
  /** Asked while the message waits, and right before it is sent. Without a reason left, it is withdrawn. */
  readonly isWanted?: () => boolean;
  /** Called with each new status. */
  readonly onChange?: (delivery: SessionDelivery) => void;
}

interface Item {
  /** The place among all messages, as a withdrawn one can finish before an earlier one. */
  readonly order: number;
  /** Aborted when a user withdraws the message or stops its turn. */
  readonly abort: AbortController;
  readonly text: string;
  readonly queuedAt: number;
  readonly watch: DeliveryWatch;
  delivery: SessionDelivery;
  /** Since when sending is not possible, or null while it is. */
  blockedAt: number | null;
}

interface Lane {
  readonly adapter: SessionAdapter;
  readonly sessionId: string;
  readonly waiting: Item[];
  /** The one that is being sent and the finished ones. */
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
  #added = 0;

  constructor({ retryMs = RETRY_MS, now = Date.now }: DeliveryQueueOptions = {}) {
    this.#retryMs = retryMs;
    this.#now = now;
  }

  /** Whether `add` would take a message now. */
  hasRoom(key: string): boolean {
    return !this.#stop.signal.aborted && (this.#lanes.get(key)?.waiting.length ?? 0) < MAX_QUEUED;
  }

  /** Null when the queue of the session is full. */
  add(
    key: string,
    adapter: SessionAdapter,
    sessionId: string,
    text: string,
    watch: DeliveryWatch = {},
  ): SessionDelivery | null {
    if (!this.hasRoom(key)) return null;
    const lane: Lane = this.#lanes.get(key) ?? {
      adapter,
      sessionId,
      waiting: [],
      started: [],
      pumping: false,
    };
    this.#lanes.set(key, lane);
    const queuedAt = this.#now();
    const createdAt = new Date(queuedAt).toISOString();
    const delivery: SessionDelivery = { id: randomUUID(), status: "queued", createdAt, error: null };
    const order = this.#added++;
    const abort = new AbortController();
    lane.waiting.push({ order, abort, text, queuedAt, watch, delivery, blockedAt: null });
    this.#pump(lane);
    return delivery;
  }

  list(key: string): SessionDelivery[] {
    const lane = this.#lanes.get(key);
    if (!lane) return [];
    return [...lane.started, ...lane.waiting]
      .sort((a, b) => a.order - b.order)
      .map(({ delivery }) => delivery);
  }

  /**
   * Withdraws a waiting message, or stops the turn of the one that is being sent. A turn that started
   * just before a withdrawal is stopped, too, because the user wants that message gone.
   */
  interrupt(key: string, deliveryId: string): InterruptResult {
    const lane = this.#lanes.get(key);
    const isWanted = ({ delivery }: Item) => delivery.id === deliveryId;
    const queued = lane?.waiting.find(isWanted);
    if (lane && queued) {
      queued.abort.abort();
      this.#move(lane, queued, "stopped");
      return { delivery: queued.delivery };
    }
    const item = lane?.started.find(isWanted);
    if (!lane || item?.delivery.status !== "sending") return { refusal: ENDED };
    if (item.abort.signal.aborted) return { refusal: STOPPING };
    if (lane.adapter.noInterrupt) return { refusal: lane.adapter.noInterrupt };
    item.abort.abort();
    return { delivery: item.delivery };
  }

  /** What `interrupt` can stop now. `held` is the answer of the adapter for this session. */
  interruptOf(key: string, adapter: SessionAdapter, held: boolean | null): SessionState["interrupt"] {
    const sending = this.#lanes.get(key)?.started.find(({ delivery }) => delivery.status === "sending");
    const no = (reason: string) => ({ deliveryId: null, reason });
    if (sending?.abort.signal.aborted) return no(STOPPING);
    if (sending && !adapter.noInterrupt) return { deliveryId: sending.delivery.id, reason: null };
    if (!sending && held === true) return no(HELD_BY_OTHER);
    // T3 Code never says whether a thread is busy, so "nothing runs" could be wrong.
    if (adapter.noInterrupt && (sending || held === null)) return no(adapter.noInterrupt);
    return no(NOTHING_RUNS);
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

  /** Gives an item that is being sent or has ended its new status. */
  #move({ waiting, started }: Lane, item: Item, status: DeliveryStatus, error: string | null = null): void {
    const at = waiting.indexOf(item);
    if (at !== -1) {
      waiting.splice(at, 1);
      started.push(item);
    }
    this.#report(item, status, error);
    // The one that is being sent stays, however many are withdrawn meanwhile.
    if (started.length > MAX_FINISHED) {
      started.splice(started.findIndex(({ delivery }) => delivery.status !== "sending"), 1);
    }
  }

  #report(item: Item, status: DeliveryStatus, error: string | null = null): void {
    item.delivery = { ...item.delivery, status, error };
    item.watch.onChange?.(item.delivery);
  }

  async #sendWaiting(lane: Lane): Promise<void> {
    const { adapter, sessionId, waiting, started } = lane;
    const { signal } = this.#stop;
    while (!signal.aborted) {
      for (const queued of [...waiting]) {
        if (queued.watch.isWanted?.() === false) this.#move(lane, queued, "stopped");
      }
      const [item] = waiting;
      if (!item) return;
      /** Whether the problem is new, so the message stays first in the queue for the next try. */
      const waitsOut = (): boolean => {
        item.blockedAt ??= this.#now();
        return this.#now() - item.blockedAt < GRACE_MS;
      };
      const { sendMode, sendReason } = await adapter.sendMode(sessionId);
      // A message can be withdrawn during every `await`.
      if (item.abort.signal.aborted) continue;
      if (sendMode === "unsupported") {
        if (waitsOut()) return;
        this.#move(lane, item, "failed", sendReason);
        continue;
      }
      // Checked last, so the time in which another process can take the session stays short.
      const isBusy = async () => sendMode === "when-idle" && (await adapter.isHeld(sessionId)) !== false;
      let busy = await isBusy();
      if (!busy && item.watch.refresh) {
        busy = !(await item.watch.refresh()) || (await isBusy());
      }
      if (item.abort.signal.aborted) continue;
      if (busy) {
        item.blockedAt = null;
        if (this.#now() - item.queuedAt < MAX_WAIT_MS) return;
        this.#move(lane, item, "failed", "A process held the session for too long");
        continue;
      }
      if (signal.aborted) return;
      // Nothing may come between this and `send`, as the agent can go on at any time.
      if (item.watch.isWanted?.() === false) {
        this.#move(lane, item, "stopped");
        continue;
      }
      this.#move(lane, item, "sending");
      try {
        await adapter.send(sessionId, item.text, AbortSignal.any([signal, item.abort.signal]));
        this.#move(lane, item, item.abort.signal.aborted ? "stopped" : "delivered");
      } catch (error) {
        // First, as a stopped message must not go back into the queue.
        if (item.abort.signal.aborted) {
          this.#move(lane, item, "stopped");
          continue;
        }
        if (error instanceof NotReadyError && waitsOut()) {
          started.splice(started.indexOf(item), 1);
          waiting.unshift(item);
          this.#report(item, "queued");
          return;
        }
        if (!(error instanceof SendError)) console.error("kaiba: sending failed:", error);
        this.#move(lane, item, "failed", error instanceof SendError ? error.message : "Sending failed");
      }
    }
  }
}
