import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import {
  createSseParser,
  LOST_AFTER_MS,
  openStream,
  type StreamMessage,
  type StreamStatus,
  watchLoss,
} from "../../../src/client/lib/stream.ts";

const encoder = new TextEncoder();
let close: (() => void) | undefined;
afterEach(() => close?.());

function parseAll(chunks: string[]) {
  const parser = createSseParser();
  return chunks.flatMap((chunk) => parser(chunk));
}

test.each([
  ["one chunk", ["id: 7\nevent: world\ndata: {}\n\n"]],
  ["split in a field name", ["id: 7\neve", "nt: world\ndata: {}\n", "\n"]],
  ["CRLF", ["id: 7\r\nevent: world\r\ndata: {}\r\n\r\n"]],
  ["CRLF split between CR and LF", ["id: 7\r", "\nevent: world\r\ndata: {}\r\n\r", "\n"]],
  ["comments and no space after the colon", [": ping\n\nid:7\nevent:world\ndata:{}\n\n"]],
])("parses %s", (_name, chunks) => {
  expect(parseAll(chunks)).toEqual([{ event: "world", data: "{}", id: "7" }]);
});

test("joins data lines and leaves out an unfinished frame", () => {
  expect(parseAll(["data: a\ndata: b\n\ndata: unfinished"])).toEqual([
    { event: "message", data: "a\nb", id: undefined },
  ]);
});

/** A server that answers each connection with the next entry of `replies`. */
function serve(replies: ((signal: AbortSignal) => Response)[]) {
  const requests: Headers[] = [];
  const fetcher = (_url: string, init: RequestInit) => {
    requests.push(new Headers(init.headers));
    const reply = replies[requests.length - 1];
    if (!reply) return new Promise<Response>(() => {});
    return Promise.resolve(reply(init.signal as AbortSignal));
  };
  return { requests, fetcher };
}

function body(text: string, end: boolean) {
  return (signal: AbortSignal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(text));
          if (end) controller.close();
          else signal.addEventListener("abort", () => controller.error(signal.reason));
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
}

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await Bun.sleep(1);
  }
}

test("a change of the waits arrives, and an unknown message does not", async () => {
  const { fetcher } = serve([
    body(
      'event: waits.changed\ndata: {"epic_id":"example-app-42"}\n\nevent: other\ndata: {}\n\n',
      false,
    ),
  ]);
  const messages: StreamMessage[] = [];
  close = openStream({
    fetch: fetcher,
    onMessage: (message) => messages.push(message),
    onStatus: () => {},
  });
  await Bun.sleep(20);
  expect(messages).toEqual([{ type: "waits.changed", data: { epic_id: "example-app-42" } }]);
});

test("reconnects with the last event ID and reports its status", async () => {
  const event = (id: number) =>
    `id: ${id}\nevent: epic.event\ndata: {"seq":${id}}\n\nevent: world\ndata: {"ts":"x"}\n\n`;
  const { fetcher, requests } = serve([
    body(event(4), true),
    () => new Response("down", { status: 502 }),
    () => new Response("<html>", { headers: { "Content-Type": "text/html" } }),
    body(event(5), false),
  ]);
  const messages: StreamMessage[] = [];
  const statuses: StreamStatus[] = [];
  close = openStream({
    fetch: fetcher,
    onMessage: (message) => messages.push(message),
    onStatus: (status) => statuses.push(status),
    retryMs: 1,
  });
  await until(() => messages.length === 4);

  expect(requests.map((headers) => headers.get("Last-Event-ID"))).toEqual([null, "4", "4", "4"]);
  expect(messages.map(({ type }) => type)).toEqual([
    "epic.event",
    "world",
    "epic.event",
    "world",
  ]);
  expect(messages[2]?.data).toMatchObject({ seq: 5 });
  expect(statuses).toEqual(["live", "reconnecting", "live"]);
});

test("a silent connection is replaced, and heartbeats keep one alive", async () => {
  const silent = serve([body("event: world\ndata: {}\n\n", false)]);
  close = openStream({
    fetch: silent.fetcher,
    onMessage: () => {},
    onStatus: () => {},
    retryMs: 1,
    silenceMs: 20,
  });
  await until(() => silent.requests.length === 2);
  close();

  let beats = 0;
  const beating = serve([
    (signal) =>
      new Response(
        new ReadableStream({
          async pull(controller) {
            await Bun.sleep(10);
            if (signal.aborted) return;
            beats += 1;
            controller.enqueue(encoder.encode(": ping\n\n"));
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  ]);
  close = openStream({
    fetch: beating.fetcher,
    onMessage: () => {},
    onStatus: () => {},
    retryMs: 1,
    silenceMs: 200,
  });
  await until(() => beats === 30);
  expect(beating.requests).toHaveLength(1);
});

test("bad data and unknown events are skipped, and the ID still counts", async () => {
  const { fetcher, requests } = serve([
    body("id: 9\nevent: epic.event\ndata: {oops\n\nevent: later\ndata: {}\n\n", true),
  ]);
  const messages: StreamMessage[] = [];
  close = openStream({
    fetch: fetcher,
    onMessage: (message) => messages.push(message),
    onStatus: () => {},
    retryMs: 1,
  });
  await until(() => requests.length === 2);
  expect(messages).toEqual([]);
  expect(requests[1]?.get("Last-Event-ID")).toBe("9");
});

test("closing inside a message drops the rest of the chunk", async () => {
  const world = "event: world\ndata: {}\n\n";
  const { fetcher } = serve([body(world + world, false)]);
  let count = 0;
  const stop = openStream({
    fetch: fetcher,
    onMessage: () => {
      count += 1;
      stop();
    },
    onStatus: () => {},
  });
  await until(() => count === 1);
  await Bun.sleep(5);
  expect(count).toBe(1);
});

test.each([
  ["nothing", ""],
  ["one message", "event: world\ndata: {}\n\n"],
])("a server that sends %s and ends is asked less and less", async (_name, text) => {
  const { fetcher, requests } = serve(Array.from({ length: 50 }, () => body(text, true)));
  close = openStream({ fetch: fetcher, onMessage: () => {}, onStatus: () => {}, retryMs: 4 });
  await Bun.sleep(150);
  // 4, 8, 16, 32 and 64 ms fit, give or take the spread. Without backoff it would be over 25.
  expect(requests.length).toBeWithin(4, 9);
});

test("closing stops the stream and further attempts", async () => {
  const { fetcher, requests } = serve([
    (signal) => {
      signal.addEventListener("abort", () => aborted.push(true));
      return body("event: world\ndata: {}\n\n", false)(signal);
    },
  ]);
  const aborted: boolean[] = [];
  const statuses: StreamStatus[] = [];
  const stop = openStream({
    fetch: fetcher,
    onMessage: () => {},
    onStatus: (status) => statuses.push(status),
    retryMs: 1,
  });
  await until(() => statuses.length === 1);
  stop();
  await Bun.sleep(20);
  expect(aborted).toEqual([true]);
  expect(requests).toHaveLength(1);
  expect(statuses).toEqual(["live"]);
});

describe("a lost connection", () => {
  let changes: boolean[];
  let watch: ReturnType<typeof watchLoss>;
  beforeEach(() => {
    jest.useFakeTimers();
    changes = [];
    watch = watchLoss((lost) => changes.push(lost));
  });
  afterEach(() => {
    watch.stop();
    jest.useRealTimers();
  });

  test("is reported after 30 seconds, also when there never was one", () => {
    expect(LOST_AFTER_MS).toBe(30_000);
    jest.advanceTimersByTime(29_999);
    expect(changes).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(changes).toEqual([true]);
  });

  test("counts through the attempts in between", () => {
    watch.onStatus("live");
    jest.advanceTimersByTime(60_000);
    watch.onStatus("reconnecting");
    jest.advanceTimersByTime(20_000);
    watch.onStatus("reconnecting");
    jest.advanceTimersByTime(9_999);
    expect(changes).toEqual([]);
    jest.advanceTimersByTime(1);
    expect(changes).toEqual([true]);
  });

  test("is over as soon as the stream is live, and counts from the start again", () => {
    jest.advanceTimersByTime(30_000);
    watch.onStatus("live");
    expect(changes).toEqual([true, false]);
    watch.onStatus("reconnecting");
    jest.advanceTimersByTime(29_999);
    expect(changes).toEqual([true, false]);
    jest.advanceTimersByTime(1);
    expect(changes).toEqual([true, false, true]);
  });

  test("is not reported after stop", () => {
    watch.stop();
    jest.advanceTimersByTime(60_000);
    expect(changes).toEqual([]);
  });
});
