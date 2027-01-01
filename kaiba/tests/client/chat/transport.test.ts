import { expect, test } from "bun:test";
import type { ChatEvent, ChatRequest, ChatTransport } from "@pelen/kit/chat";
import { createKaibaTransport } from "../../../src/client/chat/transport.ts";
import { takeArrival } from "../../../src/client/chat/actions.ts";
import { ACTION_PART, MESSAGE_PART, OPEN_PART, PAGE_HEADER } from "../../../src/shared/ai.ts";

const REQUEST: ChatRequest = { message: { content: "hi" } };
const open = (id: string, address: unknown, kind = OPEN_PART) =>
  ({ type: "custom", part: { type: "custom", id, kind, data: { address, label: "A page" } } }) as ChatEvent;

/** What the page opens, and what the chat sees, for the events of a server. */
async function run(events: ChatEvent[], onEvent?: (event: ChatEvent, abort: AbortController) => void) {
  const opened: string[] = [];
  const seen: ChatEvent[] = [];
  const abort = new AbortController();
  const source: ChatTransport = async function* () {
    for (const event of events) {
      onEvent?.(event, abort);
      yield event;
    }
  };
  const transport = createKaibaTransport({ source, page: () => "/", open: (address) => opened.push(address) });
  for await (const event of transport(REQUEST, abort.signal)) seen.push(event);
  return { opened, seen };
}

test("a live address opens once, and every event reaches the chat", async () => {
  const events = [open("a", "/world"), open("a", "/world"), open("b", "/epics/example-app-42/canvas?node=issue:43")];
  const { opened, seen } = await run(events);
  expect(opened).toEqual(["/world", "/epics/example-app-42/canvas?node=issue:43"]);
  expect(seen).toEqual(events);
});

test("only an address of Kaiba opens, and only from its own kind of part", async () => {
  const { opened } = await run([
    open("a", "https://evil.example/"),
    open("b", "//evil.example"),
    open("c", "/api/epics"),
    open("d", undefined),
    open("e", "/world", ACTION_PART),
    { type: "delta", text: "/world" },
  ]);
  expect(opened).toEqual([]);
});

test("nothing opens after the user has stopped the answer", async () => {
  const { opened } = await run([open("a", "/world")], (_event, abort) => abort.abort());
  expect(opened).toEqual([]);
});

test("every message says which page the user looks at", async () => {
  const sent: (string | null)[] = [];
  let page = "/world";
  const transport = createKaibaTransport({
    page: () => page,
    open: () => {},
    fetch: ((_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers).get(PAGE_HEADER));
      return Promise.resolve(new Response(null, { status: 503 }));
    }) as unknown as typeof fetch,
  });
  for (const next of ["/world", "/epics/example-app-42/canvas?node=issue:43"]) {
    page = next;
    for await (const _ of transport(REQUEST, new AbortController().signal));
  }
  expect(sent).toEqual(["/world", "/epics/example-app-42/canvas?node=issue:43"]);
});

test("a conversation that is gone after a restart says what to do", async () => {
  const answering = (status: number) =>
    createKaibaTransport({
      page: () => "/",
      open: () => {},
      fetch: (() => Promise.resolve(new Response(null, { status }))) as unknown as typeof fetch,
    });
  const errors = async (status: number) => {
    const events = await Array.fromAsync(answering(status)(REQUEST, new AbortController().signal));
    return events.map((event) => (event.type === "error" ? event.message : event.type));
  };
  expect(await errors(404)).toEqual([expect.stringContaining("Start a new chat")]);
  expect(await errors(503)).not.toEqual([expect.stringContaining("Start a new chat")]);
});

test("only a live message that the chat can show has arrived, and only once", async () => {
  const ids = ["a1", "b2", "c3"].map((part) => part.repeat(16));
  const message = (id: string, state = "pending") =>
    ({
      type: "custom",
      part: {
        type: "custom",
        id,
        kind: MESSAGE_PART,
        data: {
          id,
          state,
          epicId: "e",
          epicTitle: "e",
          nodeId: "issue:1",
          nodeLabel: "n",
          session: { id: "s", provider: "codex", title: null },
          text: "Go on",
          expiresAt: "2026-01-05T10:10:00.000Z",
          needsClick: null,
        },
      },
    }) as ChatEvent;
  const [live = "", broken = "", stopped = ""] = ids;
  // The card appears with the event, so it has to be known by then.
  const known: boolean[] = [];
  const source: ChatTransport = async function* () {
    yield message(live);
    yield message(live);
    yield message(broken, "unknown");
  };
  const transport = createKaibaTransport({ source, page: () => "/", open: () => {} });
  for await (const _ of transport(REQUEST, new AbortController().signal)) known.push(takeArrival(live));
  expect(known).toEqual([true, false, false]);
  expect(takeArrival(broken)).toBe(false);
  await run([message(stopped)], (_event, abort) => abort.abort());
  expect(takeArrival(stopped)).toBe(false);
});
