import { expect, test } from "bun:test";
import { createHistoryLoader } from "../../../src/client/replay/loader.ts";
import type { EpicDetail, EpicEvent, EpicState } from "../../../src/shared/contracts.ts";
import { fold } from "../../../src/shared/fold.ts";
import { syntheticEpic } from "./synthetic.ts";

const HISTORY = syntheticEpic(5, 40);
const rewritten = HISTORY.map((event) => ({ ...event, summary: `Again: ${event.summary}` }));

/** A server whose history a test can replace, and that remembers what it was asked for. */
function server(initial: EpicEvent[]) {
  const asked: number[] = [];
  const it = {
    history: initial,
    asked,
    /** Runs once, between the request and the answer. */
    meanwhile: undefined as (() => void) | undefined,
    async epic(): Promise<EpicDetail> {
      const state = fold(it.history) as EpicState;
      return { state, hazards: [], handoffs: [], has_summary: false };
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
