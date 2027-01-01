import { STREAM_HEARTBEAT_MS, type StreamEvents } from "../../shared/contracts.ts";

/** One event of `/api/stream`. `type` tells which data it carries. */
export type StreamMessage = {
  [K in keyof StreamEvents]: { type: K; data: StreamEvents[K] };
}[keyof StreamEvents];

export type StreamStatus = "connecting" | "live" | "reconnecting";

export interface StreamOptions {
  onMessage: (message: StreamMessage) => void;
  /** Called with `live` each time the stream opens, and with `reconnecting` when it is lost. */
  onStatus: (status: StreamStatus) => void;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The first delay before a new attempt. It doubles up to 30 times itself. */
  retryMs?: number;
  /** After this long without a byte, the connection counts as dead. */
  silenceMs?: number;
}

/** After this long without a connection, it takes more than a moment. */
export const LOST_AFTER_MS = 30_000;

/**
 * Calls `onChange` with true after `LOST_AFTER_MS` without a live stream, counted from now or from the
 * loss, however many attempts there are in between. With false as soon as the stream is live again.
 */
export function watchLoss(onChange: (lost: boolean) => void): {
  onStatus: (status: StreamStatus) => void;
  stop: () => void;
} {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lost = false;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const start = () => {
    timer ??= setTimeout(() => {
      lost = true;
      onChange(true);
    }, LOST_AFTER_MS);
  };
  start();
  return {
    onStatus(status) {
      if (status !== "live") return start();
      stop();
      if (lost) onChange(false);
      lost = false;
    },
    stop,
  };
}

const MESSAGE_TYPES: Record<keyof StreamEvents, true> = {
  "epic.event": true,
  "epic.changed": true,
  "waits.changed": true,
  world: true,
};

/**
 * Follows `/api/stream` until the returned function is called. EventSource gives up for good on a
 * 502 and cannot send `Last-Event-ID` on a new connection, so this uses fetch.
 */
export function openStream(options: StreamOptions): () => void {
  const { onMessage, onStatus, retryMs = 1_000, silenceMs = 3 * STREAM_HEARTBEAT_MS } = options;
  const fetcher = options.fetch ?? ((url, init) => fetch(url, init));
  const stopped = new AbortController();
  let lastEventId: string | undefined;
  let status: StreamStatus = "connecting";

  const report = (next: StreamStatus) => {
    if (next === status || stopped.signal.aborted) return;
    status = next;
    onStatus(next);
  };

  async function connect(): Promise<void> {
    const connection = new AbortController();
    const signal = AbortSignal.any([stopped.signal, connection.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const heard = () => {
      clearTimeout(timer);
      timer = setTimeout(() => connection.abort(new Error("The stream went silent")), silenceMs);
    };
    heard();
    try {
      const response = await fetcher("/api/stream", {
        headers: {
          Accept: "text/event-stream",
          ...(lastEventId === undefined ? {} : { "Last-Event-ID": lastEventId }),
        },
        cache: "no-store",
        signal,
      });
      const isStream = response.headers.get("Content-Type")?.startsWith("text/event-stream");
      if (!response.ok || !isStream || !response.body) {
        await response.body?.cancel();
        throw new Error(`The stream answered with status ${response.status}`);
      }
      if (signal.aborted) return;
      report("live");
      const parse = createSseParser();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done || signal.aborted) return;
        heard();
        for (const frame of parse(value)) {
          // A listener may have closed the stream.
          if (signal.aborted) return;
          if (frame.id !== undefined) lastEventId = frame.id;
          const message = toMessage(frame);
          if (message) onMessage(message);
        }
      }
    } finally {
      clearTimeout(timer);
      connection.abort();
    }
  }

  async function run(): Promise<void> {
    let delay = retryMs;
    while (!stopped.signal.aborted) {
      const start = Date.now();
      try {
        await connect();
      } catch {
        // Every failure has the same answer: try again. The status tells the user.
      }
      // Only a connection that lasted proves that the server is well.
      if (Date.now() - start > retryMs * 10) delay = retryMs;
      report("reconnecting");
      // Spread out, so that many open tabs do not all return in the same instant.
      await sleep(delay * (0.75 + Math.random() / 2), stopped.signal);
      delay = Math.min(delay * 2, retryMs * 30);
    }
  }

  void run();
  return () => stopped.abort();
}

export interface SseFrame {
  event: string;
  data: string;
  id: string | undefined;
}

/** Returns a function that takes text as it arrives and returns the frames it completes. */
export function createSseParser(): (chunk: string) => SseFrame[] {
  let rest = "";
  let event = "";
  let data: string[] = [];
  let id: string | undefined;

  return (chunk) => {
    const frames: SseFrame[] = [];
    rest += chunk;
    // A CR at the end may be half of a CRLF, so it waits for the next chunk.
    const end = rest.endsWith("\r") ? rest.length - 1 : rest.length;
    const lines = rest.slice(0, end).split(/\r\n|\r|\n/);
    rest = (lines.pop() ?? "") + rest.slice(end);
    for (const line of lines) {
      if (line === "") {
        if (data.length > 0) frames.push({ event: event || "message", data: data.join("\n"), id });
        event = "";
        data = [];
        id = undefined;
        continue;
      }
      const colon = line.indexOf(":");
      const field = colon < 0 ? line : line.slice(0, colon);
      const value = colon < 0 ? "" : line.slice(colon + 1).replace(/^ /, "");
      if (field === "event") event = value;
      else if (field === "data") data.push(value);
      else if (field === "id") id = value;
    }
    return frames;
  };
}

function toMessage({ event, data }: SseFrame): StreamMessage | undefined {
  if (!Object.hasOwn(MESSAGE_TYPES, event)) return undefined;
  try {
    return { type: event, data: JSON.parse(data) } as StreamMessage;
  } catch {
    return undefined;
  }
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}
