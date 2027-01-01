import { afterEach, expect, test } from "bun:test";
import { ApiError } from "../../../src/client/lib/api.ts";
import {
  createSessionApi,
  openSessionStream,
  type SessionStreamOptions,
  type SessionStreamStatus,
} from "../../../src/client/lib/sessions.ts";
import type {
  AgentSession,
  SessionDelivery,
  SessionEntry,
  SessionState,
  SessionStreamEvents,
} from "../../../src/shared/sessions.ts";
import { message } from "../waits.ts";

const encoder = new TextEncoder();
const SID = "0123456789abcdef0123456789abcdef";
let close: (() => void) | undefined;
afterEach(() => close?.());

const session: AgentSession = {
  id: SID,
  provider: "claudeAgent",
  title: "Build the page",
  role: null,
  matchType: "thread",
  branch: "feat/example",
  updatedAt: "2027-01-01T10:00:00.000Z",
  sendMode: "when-idle",
  sendReason: null,
  held: false,
};

const delivery: SessionDelivery = {
  id: "d1",
  status: "queued",
  createdAt: "2027-01-01T10:01:00.000Z",
  error: null,
};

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

const state: SessionState = {
  held: false,
  sendMode: "when-idle",
  sendReason: null,
  deliveries: [],
  interrupt: { deliveryId: null, reason: null },
};

const entry = (id: string, text = "hi"): SessionEntry => ({
  id,
  role: "assistant",
  text,
  truncated: false,
  ts: null,
});

const entriesEvent = (id = "e1", reset = true) =>
  `event: session.entries\ndata: ${JSON.stringify({ reset, entries: [entry(id)] })}\n\n`;
const stateEvent = `event: session.state\ndata: ${JSON.stringify(state)}\n\n`;

/** Opens the stream with recorders for every callback. Counts `onMissing` calls. */
function open(fetch: SessionStreamOptions["fetch"], overrides: Partial<SessionStreamOptions> = {}) {
  const seen = {
    entries: [] as SessionStreamEvents["session.entries"][],
    states: [] as SessionState[],
    statuses: [] as SessionStreamStatus[],
    missing: 0,
  };
  close = openSessionStream(SID, {
    fetch,
    onEntries: (update) => seen.entries.push(update),
    onState: (next) => seen.states.push(next),
    onStatus: (status) => seen.statuses.push(status),
    onMissing: () => {
      seen.missing += 1;
    },
    retryMs: 1,
    silenceMs: 1_000,
    ...overrides,
  });
  return seen;
}

test("list asks for the sessions of one node, with its ID encoded", async () => {
  const urls: string[] = [];
  const api = createSessionApi((url) => {
    urls.push(url);
    return Promise.resolve(Response.json({ sessions: [session] }));
  });

  await expect(api.list("example-app-42", "issue:43")).resolves.toEqual([session]);
  expect(urls).toEqual(["/api/epics/example-app-42/nodes/issue%3A43/sessions"]);
});

test("send and interrupt POST JSON, and a 409 rejects with its message and status", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const api = createSessionApi((url, init) => {
    calls.push({ url, init });
    return Promise.resolve(Response.json({ delivery }, { status: 202 }));
  });

  await expect(api.send(SID, "hello")).resolves.toEqual(delivery);
  await expect(api.interrupt(SID, "d1")).resolves.toEqual(delivery);

  expect(calls.map((call) => call.url)).toEqual([
    `/api/sessions/${SID}/messages`,
    `/api/sessions/${SID}/interrupt`,
  ]);
  for (const { init } of calls) {
    expect(init?.method).toBe("POST");
    expect(new Headers(init?.headers).get("Content-Type")).toBe("application/json");
  }
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ text: "hello" });
  expect(JSON.parse(String(calls[1]?.init?.body))).toEqual({ deliveryId: "d1" });

  const conflict = createSessionApi(() =>
    Promise.resolve(Response.json({ error: "This turn has already ended" }, { status: 409 })),
  );
  const error = await conflict.interrupt(SID, "d1").catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(ApiError);
  expect(error).toMatchObject({ status: 409, message: "This turn has already ended" });
});

test("a nudge names the wait and the session, and answers with the message", async () => {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const api = createSessionApi((url, init) => {
    calls.push({ url, init });
    return Promise.resolve(Response.json({ message: message() }, { status: 202 }));
  });
  const request = { waitId: "event:36", sessionId: SID };
  expect(await api.nudge("example/42", "issue:45", request)).toEqual(message());
  expect(calls[0]?.url).toBe("/api/epics/example%2F42/nodes/issue%3A45/nudge");
  expect(calls[0]?.init?.method).toBe("POST");
  expect(new Headers(calls[0]?.init?.headers).get("Content-Type")).toBe("application/json");
  expect(JSON.parse(String(calls[0]?.init?.body))).toEqual(request);
});

test("a 200 without an event is not live, and the first entries make it live once", async () => {
  let push: (text: string) => void = () => {};
  const { fetcher, requests } = serve([
    (signal) =>
      new Response(
        new ReadableStream({
          start(controller) {
            push = (text) => controller.enqueue(encoder.encode(text));
            signal.addEventListener("abort", () => controller.error(signal.reason));
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  ]);
  const seen = open(fetcher);

  await until(() => requests.length === 1);
  await Bun.sleep(10);
  expect(seen.statuses).not.toContain("live");

  push(entriesEvent("e1"));
  await until(() => seen.entries.length === 1);
  push(entriesEvent("e2", false));
  await until(() => seen.entries.length === 2);
  expect(seen.statuses.filter((status) => status === "live")).toHaveLength(1);
});

test("a 404 calls onMissing once per attempt, and the stream tries again", async () => {
  const served = serve([
    () => new Response("gone", { status: 404 }),
    () => new Response("gone", { status: 404 }),
    body(entriesEvent(), false),
  ]);
  const seen = open(served.fetcher);

  await until(() => seen.entries.length === 1);
  expect(served.requests).toHaveLength(3);
  expect(seen.missing).toBe(2);
});

test("a stream that ends before its first entries calls onMissing", async () => {
  const served = serve([body(": ping\n\n", true)]);
  const seen = open(served.fetcher);

  await until(() => seen.missing === 1);
  await until(() => served.requests.length === 2);
  expect(seen.missing).toBe(1);
});

test("a stream that ends after its first entries does not call onMissing", async () => {
  const served = serve([body(entriesEvent(), true)]);
  const seen = open(served.fetcher);

  await until(() => served.requests.length === 2);
  expect(seen.entries).toHaveLength(1);
  expect(seen.missing).toBe(0);
});

test("a rejected fetch does not call onMissing", async () => {
  let attempts = 0;
  const seen = open(() => {
    attempts += 1;
    return Promise.reject(new TypeError("fetch failed"));
  });

  await until(() => attempts === 2);
  expect(seen.missing).toBe(0);
});

test("a 502 does not call onMissing", async () => {
  const served = serve([
    () => new Response("down", { status: 502 }),
    body(entriesEvent(), false),
  ]);
  const seen = open(served.fetcher);

  await until(() => served.requests.length === 2);
  expect(seen.missing).toBe(0);
});

test("silence leads to lost and a new request, without onMissing", async () => {
  const served = serve([body(entriesEvent(), false)]);
  const seen = open(served.fetcher, { silenceMs: 20 });

  await until(() => seen.statuses.includes("lost") && served.requests.length === 2);
  expect(seen.missing).toBe(0);
});

/** A body that ends on abort instead of failing, so only the signal tells the two apart. */
function endsOnAbort(text: string) {
  return (signal: AbortSignal) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(text));
          signal.addEventListener("abort", () => controller.close());
        },
      }),
      { headers: { "Content-Type": "text/event-stream" } },
    );
}

test.each([
  ["fails", body(": ping\n\n", false)],
  ["ends", endsOnAbort(": ping\n\n")],
])("silence before the first entries is a lost connection when the body %s", async (_name, reply) => {
  const served = serve([reply]);
  const seen = open(served.fetcher, { silenceMs: 20 });

  await until(() => served.requests.length === 2);
  expect(seen.statuses).toEqual(["lost"]);
  expect(seen.missing).toBe(0);
});

test("a stream that its owner closes before the first entries reports nothing", async () => {
  const served = serve([endsOnAbort(stateEvent)]);
  const seen = open(served.fetcher);

  await until(() => seen.states.length === 1);
  close?.();
  await Bun.sleep(30);
  expect(seen).toMatchObject({ entries: [], statuses: [], missing: 0 });
  expect(served.requests).toHaveLength(1);
});

test("a 404 that arrives after the owner closed the stream reports nothing", async () => {
  let answer: (response: Response) => void = () => {};
  let requests = 0;
  const seen = open(() => {
    requests += 1;
    return new Promise<Response>((resolve) => {
      answer = resolve;
    });
  });

  await until(() => requests === 1);
  close?.();
  answer(new Response("gone", { status: 404 }));
  await Bun.sleep(30);
  expect(seen).toMatchObject({ statuses: [], missing: 0 });
  expect(requests).toBe(1);
});

test("closing inside onEntries drops the rest of the chunk and makes no request", async () => {
  const served = serve([body(entriesEvent("e1") + stateEvent + entriesEvent("e2"), false)]);
  let stop: () => void = () => {};
  let entryCalls = 0;
  let stateCalls = 0;
  stop = openSessionStream(SID, {
    fetch: served.fetcher,
    onEntries: () => {
      entryCalls += 1;
      stop();
    },
    onState: () => {
      stateCalls += 1;
    },
    onStatus: () => {},
    onMissing: () => {},
    retryMs: 1,
    silenceMs: 1_000,
  });
  close = () => stop();

  await until(() => entryCalls === 1);
  await Bun.sleep(30);
  expect(entryCalls).toBe(1);
  expect(stateCalls).toBe(0);
  expect(served.requests).toHaveLength(1);
});

test("bad JSON and unknown events are skipped, and the stream goes on", async () => {
  const served = serve([
    body(
      "event: session.entries\ndata: {oops\n\n" +
        "event: nope\ndata: {}\n\n" +
        "event: session.state\ndata: [\n\n" +
        entriesEvent("e1"),
      false,
    ),
  ]);
  const seen = open(served.fetcher);

  await until(() => seen.entries.length === 1);
  expect(seen.entries).toEqual([{ reset: true, entries: [entry("e1")] }]);
  expect(seen.states).toEqual([]);
  expect(served.requests).toHaveLength(1);
});
