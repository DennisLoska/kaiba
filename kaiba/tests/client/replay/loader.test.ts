import { expect, test } from "bun:test";
import { createHistoryLoader } from "../../../src/client/replay/loader.ts";
import type { EpicDetail, EpicEvent, EpicState } from "../../../src/shared/contracts.ts";
import { eventHealth } from "../../../src/shared/epic-list.ts";
import { fold } from "../../../src/shared/fold.ts";
import type { EpicTruth } from "../../../src/shared/truth.ts";
import type { NodeWait, WaitMessage } from "../../../src/shared/waits.ts";
import { message, wait } from "../waits.ts";
import { syntheticEpic } from "./synthetic.ts";

const HISTORY = syntheticEpic(5, 40);
const rewritten = HISTORY.map((event) => ({ ...event, summary: `Again: ${event.summary}` }));

/** A server whose history a test can replace, and that remembers what it was asked for. */
function server(initial: EpicEvent[]) {
  const asked: number[] = [];
  const it = {
    history: initial,
    asked,
    waits: [] as NodeWait[],
    messages: [] as WaitMessage[],
    ready: false,
    truth: { epic: { status: "active", closed_at: null }, nodes: {}, coordinator: null, read_at: null, unread: [] } as EpicTruth,
    /** Runs once, between the request and the answer. */
    meanwhile: undefined as (() => void) | undefined,
    async epic(): Promise<EpicDetail> {
      const state = fold(it.history) as EpicState;
      return {
        state,
        hazards: [],
        handoffs: [],
        has_summary: false,
        waits: it.waits,
        wait_messages: it.messages,
        waits_ready: it.ready,
        truth: it.truth,
        health: eventHealth(state),
      };
    },
    async allEvents(_: string, after = 0): Promise<EpicEvent[]> {
      asked.push(after);
      const answer = it.history.filter(({ seq }) => seq > after);
      it.meanwhile?.();
      it.meanwhile = undefined;
      return answer;
    },
  };
  return it;
}

test("asks only for new events, and gets the state of a full load", async () => {
  const source = server(HISTORY.slice(0, 30));
  const loader = createHistoryLoader("example-large-1", source);
  const first = await loader.load();
  expect(first.timeline.lastSeq).toBe(30);
  source.history = HISTORY;
  const second = await loader.load();
  expect(source.asked).toEqual([0, 30]);
  expect(second.timeline.latest).toEqual(fold(HISTORY) as EpicState);
  // The events already here are the same objects, so the page keeps their rows.
  expect(second.timeline.events[0]).toBe(first.timeline.events[0] as EpicEvent);
  expect((await loader.load()).timeline).toBe(second.timeline);
});

test("starts over when it was told that the history changed", async () => {
  const source = server(HISTORY);
  const loader = createHistoryLoader("example-large-1", source);
  await loader.load();
  source.history = rewritten;
  loader.distrust();
  expect((await loader.load()).timeline.events).toEqual(rewritten);
  expect(source.asked).toEqual([0, 0]);
});

test("a change in the middle of a load counts for the next one", async () => {
  const source = server(HISTORY);
  const loader = createHistoryLoader("example-large-1", source);
  source.meanwhile = () => {
    source.history = rewritten;
    loader.distrust();
  };
  expect((await loader.load()).timeline.events).toEqual(HISTORY);
  expect((await loader.load()).timeline.events).toEqual(rewritten);
});

test("a shorter history replaces the longer one, although nobody said so", async () => {
  const source = server(HISTORY);
  const loader = createHistoryLoader("example-large-1", source);
  await loader.load();
  source.history = rewritten.slice(0, 12);
  expect((await loader.load()).timeline.events).toEqual(rewritten.slice(0, 12));
});

test("hands on what is observed now", async () => {
  const source = server(HISTORY);
  const loader = createHistoryLoader("example-large-1", source);
  const health = eventHealth(fold(HISTORY) as EpicState);
  expect(await loader.load()).toMatchObject({ truth: source.truth, health });
  source.truth = { ...source.truth, unread: ["GitHub"] };
  expect((await loader.load()).truth.unread).toEqual(["GitHub"]);
  expect(source.asked).toEqual([0, HISTORY.length]);
});

test("hands on the waits and their messages, without loading the history again", async () => {
  const source = server(HISTORY);
  const loader = createHistoryLoader("example-large-1", source);
  const first = await loader.load();
  expect(first).toMatchObject({ waits: [], messages: [], waitsReady: false });
  source.waits = [wait()];
  source.messages = [message()];
  source.ready = true;
  const second = await loader.load();
  expect(second).toMatchObject({ waits: [wait()], messages: [message()], waitsReady: true });
  expect(second.timeline).toBe(first.timeline);
  expect(source.asked).toEqual([0, HISTORY.length]);
});
