import { beforeAll, describe, expect, test } from "bun:test";
import { layoutEpic } from "../../../src/client/canvas/layout.ts";
import { stepDelay } from "../../../src/client/replay/replay.ts";
import { hazardsAt, Timeline } from "../../../src/client/replay/timeline.ts";
import { pairEvents } from "../../../src/client/sequence/model.ts";
import type { EpicEvent, EpicState, Hazard } from "../../../src/shared/contracts.ts";
import { currentHazards } from "../../../src/shared/epic-list.ts";
import { fold } from "../../../src/shared/fold.ts";
import { GOLDEN, readJson, readJsonl } from "../../fixtures.ts";
import { syntheticEpic } from "./synthetic.ts";

let events: EpicEvent[];
let golden: EpicState;
let hazards: Hazard[];

beforeAll(async () => {
  events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
  golden = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
  hazards = currentHazards((await readJsonl(`${GOLDEN}/hazards.jsonl`)) as Hazard[]);
});

describe("Timeline", () => {
  test("a replay to the last event gives the live state", () => {
    const timeline = new Timeline(events);
    expect(timeline.stateAt(golden.seq)).toEqual(golden);
    expect(timeline.latest).toEqual(golden);
    expect(timeline.lastSeq).toBe(80);
  });

  test("every step equals a fold of the events so far, in any order of visits", () => {
    const timeline = new Timeline(events);
    const visits = [...events.keys()].map((index) => ((index * 37) % events.length) + 1);
    expect(new Set(visits).size).toBe(events.length);
    for (const seq of [...visits, 63, 64, 65, 64, 63]) {
      expect(timeline.stateAt(seq), `seq ${seq}`).toEqual(fold(events.slice(0, seq)));
    }
  });

  test("before the first event there is nothing", () => {
    const timeline = new Timeline(events);
    expect(timeline.stateAt(0)).toBeUndefined();
    expect(timeline.eventAt(0)).toBeUndefined();
    expect(timeline.eventAt(1)?.kind).toBe("epic.started");
    expect(new Timeline().latest).toBeUndefined();
  });

  test("events that arrive in parts, or twice, change nothing", () => {
    const whole = new Timeline(events);
    let parts = new Timeline(events.slice(0, 10));
    parts = parts.extend(events.slice(5, 70)).extend(events.slice(60)).extend([]);
    expect(parts.extend(events)).toBe(parts);
    expect(parts.events).toEqual(whole.events);
    expect(parts.latest).toEqual(whole.latest);
    expect(parts.nodes).toEqual(whole.nodes);
    for (const seq of [1, 9, 64, 66, 79]) expect(parts.stateAt(seq)).toEqual(whole.stateAt(seq));
  });

  test("a deleted node stays known, so the layout has room for it in a replay", () => {
    const last = events.at(-1);
    if (!last) throw new Error("no events");
    const deletion = { ...last, seq: 81, patch: { nodes: { "issue:46": null } } };
    const timeline = new Timeline([...events, deletion]);
    expect(timeline.latest?.nodes["issue:46"]).toBeUndefined();
    expect(timeline.nodes["issue:46"]?.label).toContain("Import notes");
    expect(timeline.stateAt(80)?.nodes["issue:46"]?.status).toBe("skipped");
  });
});

test("hazards are open, resolved or unknown as they were at that time", () => {
  const timeline = new Timeline(events);
  const at = (seq: number) => hazardsAt(timeline, hazards, seq).map(({ status }) => status);
  expect(at(15)).toEqual([]);
  expect(at(16)).toEqual(["open"]);
  expect(at(17)).toEqual(["resolved"]);
  expect(at(51)).toEqual(["resolved", "open"]);
  expect(hazardsAt(timeline, hazards, 16)[0]?.mitigation).toBeNull();
  expect(hazardsAt(timeline, hazards, 80)).toEqual(hazards);
});

test("a short epic plays at a readable pace, and a long one does not take forever", () => {
  expect(stepDelay(80, 1)).toBe(700);
  expect(stepDelay(80, 2)).toBe(350);
  expect(stepDelay(2_000, 1)).toBe(90);
  expect(stepDelay(0, 0.5)).toBe(1_400);
});

test("200 nodes and 2,000 events stay fast", () => {
  const large = syntheticEpic(200, 2_000);
  expect(large).toHaveLength(2_000);
  // The best of five: other work on the machine can only make a run slower, never faster.
  const measure = <T>(task: () => T): { result: T; ms: number } => {
    let result = task();
    let ms = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 5; run += 1) {
      const start = performance.now();
      result = task();
      ms = Math.min(ms, performance.now() - start);
    }
    return { result, ms };
  };
  const built = measure(() => new Timeline(large));
  const timeline = built.result;
  expect(Object.keys(timeline.nodes)).toHaveLength(200);
  expect(timeline.latest).toEqual(fold(large) as EpicState);

  const layout = measure(() => layoutEpic(timeline.nodes, timeline.edges, "lanes", "right"));
  expect(layout.result.lanes).toHaveLength(10);
  const seeks = Array.from({ length: 200 }, (_, index) => ((index * 983) % 2_000) + 1);
  const scrub = measure(() => {
    for (const seq of seeks) timeline.stateAt(seq);
  });
  const pairs = measure(() => pairEvents(large));
  console.log(
    `200 nodes, 2,000 events: fold ${built.ms.toFixed(1)} ms, layout ${layout.ms.toFixed(1)} ms, ` +
      `seek ${(scrub.ms / seeks.length).toFixed(2)} ms, pairs ${pairs.ms.toFixed(1)} ms`,
  );
  // A frame has 16 ms.
  expect(built.ms).toBeLessThan(500);
  expect(layout.ms).toBeLessThan(50);
  expect(scrub.ms / seeks.length).toBeLessThan(16);
  expect(pairs.ms).toBeLessThan(50);
});
