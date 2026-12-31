import { beforeAll, describe, expect, test } from "bun:test";
import { Timeline } from "../../../src/client/replay/timeline.ts";
import {
  actorsOf,
  eventLinks,
  filterEvents,
  formatDuration,
  groupByPhase,
  layoutBars,
  NO_FILTER,
  pairEvents,
} from "../../../src/client/sequence/model.ts";
import type { EpicEvent } from "../../../src/shared/contracts.ts";
import { GOLDEN, readJsonl } from "../../fixtures.ts";

let events: EpicEvent[];
let timeline: Timeline;
beforeAll(async () => {
  events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
  timeline = new Timeline(events);
});

function event(seq: number, minute: number, fields: Partial<EpicEvent>): EpicEvent {
  return {
    v: 1,
    id: String(seq),
    epic_id: "example-app-42",
    seq,
    ts: new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString(),
    kind: "note",
    actor: "coordinator",
    severity: "info",
    summary: "",
    provenance: "live",
    patch: {},
    data: {},
    ...fields,
  };
}

describe("pairs", () => {
  test("match by kind and node, latest first", () => {
    const spans = pairEvents([
      event(1, 0, { kind: "ci.started", node: "issue:1" }),
      event(2, 1, { kind: "ci.started", node: "issue:2" }),
      event(3, 2, { kind: "ci.started", node: "issue:1" }),
      event(4, 5, { kind: "council.finished", node: "issue:1" }),
      event(5, 6, { kind: "ci.finished", node: "issue:1" }),
      event(6, 9, { kind: "ci.finished", node: "issue:1" }),
      event(7, 9, { kind: "ci.finished", node: "issue:1" }),
    ]);
    expect(
      spans.map(({ started, finished, ms }) => [started.seq, finished.seq, ms / 60_000]),
    ).toEqual([
      [3, 5, 4],
      [1, 6, 9],
    ]);
  });

  test("compare the target when there is no node", () => {
    const spans = pairEvents([
      event(1, 0, { kind: "deploy.started", target: "host" }),
      event(2, 1, { kind: "deploy.finished", target: "github" }),
      event(3, 2, { kind: "deploy.finished", target: "host", actor: "user" }),
    ]);
    expect(spans.map(({ finished }) => finished.seq)).toEqual([3]);
  });

  test("find every pair of the golden epic", () => {
    const spans = pairEvents(events);
    expect(spans).toHaveLength(
      events.filter(({ kind }) => /^(?!child).*\.finished$/.test(kind)).length,
    );
    const council = spans.find(({ finished }) => finished.seq === 25);
    expect(council?.started.seq).toBe(24);
    expect(formatDuration(council?.ms ?? 0)).toBe("8 min");
    // Three waves on one node, each closed before the next one starts.
    const waves = spans.filter(({ started }) => started.kind === "wave.started");
    expect(waves.map(({ started, finished }) => started.data.wave === finished.data.wave)).toEqual([
      true,
      true,
      true,
    ]);
  });
});

test("durations have at most two units", () => {
  const second = 1000;
  expect(formatDuration(137)).toBe("137 ms");
  expect(formatDuration(4 * second)).toBe("4 s");
  expect(formatDuration(59.7 * second)).toBe("1 min");
  expect(formatDuration(510 * second)).toBe("8 min 30 s");
  expect(formatDuration(3_600 * second)).toBe("1 h");
  expect(formatDuration(12_010 * second)).toBe("3 h 20 min");
  expect(formatDuration(187_200 * second)).toBe("2 d 4 h");
});

test("the golden epic goes from phase 0 to the closeout without losing an event", () => {
  const groups = groupByPhase(events);
  expect(groups.map(({ phase, number }) => [phase, number])).toEqual([
    ["charter", 0],
    ["discovery", 1],
    ["blueprint", 2],
    ["execution", 3],
    ["release", 4],
    ["deploy", 5],
    ["acceptance", 6],
    ["closeout", 7],
  ]);
  expect(groups.flatMap((group) => group.events)).toEqual(events);
});

test("an unknown phase has no number", () => {
  const groups = groupByPhase([event(1, 0, { patch: { epic: { phase: "field-test" } } })]);
  expect(groups).toMatchObject([{ phase: "field-test", number: undefined }]);
});

test("every actor has a lane, with the children in the middle", () => {
  expect(actorsOf(events)).toEqual([
    "user",
    "coordinator",
    "scout",
    "architect",
    "child:43",
    "child:44",
    "child:45",
    "child:example-docs-7",
    "council",
    "ci",
    "github",
    "host",
  ]);
  expect(actorsOf([event(1, 0, { actor: "child:9" })])).toEqual(["child:9"]);
});

describe("filter", () => {
  const seqs = (filter: Partial<typeof NO_FILTER>) =>
    filterEvents(events, { ...NO_FILTER, ...filter }, timeline.nodes).map(({ seq }) => seq);

  test("nothing chosen shows everything", () => {
    expect(seqs({})).toHaveLength(80);
  });
  test("by severity and worse", () => {
    expect(seqs({ severity: "warn" })).toEqual([15, 16, 20, 26, 45, 50, 51]);
    expect(seqs({ severity: "error" })).toEqual([16, 20, 51]);
  });
  test("by actor on either side", () => {
    expect(seqs({ actor: "user" })).toEqual([2, 63, 78, 79, 80]);
  });
  test("by words in the summary, the kind or the label of the node", () => {
    expect(seqs({ text: "merge GATE failed" })).toEqual([26]);
    expect(seqs({ text: "pr.merged" })).toEqual([28, 42, 58, 69]);
    expect(seqs({ text: "transactional pr" })).toContain(18);
    expect(seqs({ text: "nothing like this" })).toEqual([]);
  });
});

describe("links", () => {
  test("a PR event links to its PR, and a launch to its issue", () => {
    const links = (seq: number) => eventLinks(events[seq - 1] as EpicEvent, timeline);
    expect(links(18)).toEqual([
      { label: "PR #51", href: "https://github.com/example/app/pull/51" },
    ]);
    expect(links(12)).toEqual([
      { label: "Issue", href: "https://github.com/example/app/issues/43" },
    ]);
    expect(links(2)).toEqual([]);
  });

  test("an address that is not safe never becomes a link", () => {
    for (const url of ["javascript:alert(1)", "http://example.com/", "data:text/html,x", "/x"]) {
      const node = { type: "issue", label: "X", status: "running", url, pr: { number: 1, url } };
      const launched = event(1, 0, {
        kind: "child.launched",
        node: "issue:1",
        patch: { nodes: { "issue:1": node } },
      });
      const opened = event(2, 1, { kind: "pr.opened", node: "issue:1" });
      const unsafe = new Timeline([launched, opened]);
      expect(eventLinks(launched, unsafe)).toEqual([{ label: "Issue", href: undefined }]);
      expect(eventLinks(opened, unsafe)).toEqual([{ label: "PR #1", href: undefined }]);
    }
  });
});

test("parallel work of one actor lies side by side", () => {
  const bars = layoutBars(pairEvents(events));
  const depth = (seq: number) => bars.find(({ span }) => span.started.seq === seq)?.depth;
  expect([depth(4), depth(5)]).toEqual([0, 1]);
  expect(depth(19)).toBe(0);
  expect(depth(22)).toBe(0);
});
