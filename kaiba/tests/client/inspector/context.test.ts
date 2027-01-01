import { beforeAll, describe, expect, test } from "bun:test";
import {
  type NodeContext,
  nodeContext,
  nowOf,
} from "../../../src/client/inspector/context.ts";
import { Timeline } from "../../../src/client/replay/timeline.ts";
import type {
  EpicEvent,
  Hazard,
  JsonObject,
  NodeStatus,
} from "../../../src/shared/contracts.ts";
import { currentHazards } from "../../../src/shared/epic-list.ts";
import type { SessionEntry } from "../../../src/shared/sessions.ts";
import { GOLDEN, readJsonl } from "../../fixtures.ts";

let events: EpicEvent[];
let hazards: Hazard[];

beforeAll(async () => {
  events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
  hazards = currentHazards((await readJsonl(`${GOLDEN}/hazards.jsonl`)) as Hazard[]);
});

// Made-up epics for the cases that the golden epic does not have.

const EPIC: JsonObject = {
  title: "Synthetic epic",
  repo: "example/app",
  issue: 7,
  url: "https://github.com/example/app/issues/7",
  status: "active",
  phase: "execution",
  provenance: "live",
  charter: { goal: "Ship the thing" },
};

const SHA = "a".repeat(40);

function eventOf(seq: number, patch: JsonObject, kind: EpicEvent["kind"] = "note"): EpicEvent {
  return {
    v: 1,
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    epic_id: "synthetic-7",
    seq,
    ts: new Date(Date.parse("2027-01-01T10:00:00.000Z") + seq * 60_000).toISOString(),
    kind,
    actor: "coordinator",
    target: "coordinator",
    severity: "info",
    summary: "Made up",
    provenance: "live",
    patch,
    data: {},
  };
}

function timelineOf(
  nodes: Record<string, JsonObject>,
  edges: Record<string, JsonObject> = {},
  epic: JsonObject = EPIC,
): Timeline {
  return new Timeline([eventOf(1, { epic, nodes, edges }, "epic.started")]);
}

const node = (label: string, status: NodeStatus, extra: JsonObject = {}): JsonObject => ({
  type: "issue",
  label,
  status,
  ...extra,
});

const hazard = (
  id: string,
  target: string | null,
  status: "open" | "resolved",
  summary: string,
): Hazard => ({
  v: 1,
  hazard_id: id,
  epic_id: "synthetic-7",
  ts: "2027-01-01T10:00:00.000Z",
  category: "data-loss",
  severity: "error",
  status,
  node: target,
  summary,
  evidence: {},
  mitigation: status === "resolved" ? "Fixed" : null,
});

describe("nodeContext on the golden epic", () => {
  test("issue:44 at the end depends on issue:43 and waits on nothing, because it is merged", () => {
    const timeline = new Timeline(events);
    const context = nodeContext(timeline, "issue:44", hazards);
    expect(context?.status).toBe("merged");
    expect(context?.wave).toBe(2);
    expect(context?.dependsOn).toEqual([
      { id: "issue:43", label: "Add a transactional note store", status: "merged" },
    ]);
    expect(context?.follows).toEqual([]);
    expect(context?.waitsOn).toEqual([]);
    expect(context?.epic).toEqual({
      title: "Offline mode for the example app",
      url: "https://github.com/example/app/issues/42",
    });
  });

  test("issue:43 follows the lead architect, which feeds it", () => {
    const context = nodeContext(new Timeline(events), "issue:43", hazards);
    expect(context?.follows).toEqual([
      { id: "architect:lead", label: "Lead architect", status: "passed" },
    ]);
    expect(context?.dependsOn).toEqual([]);
  });

  test("why is the node's own title and link", () => {
    const context = nodeContext(new Timeline(events), "issue:44", hazards);
    expect(context?.why).toEqual({
      text: "Queue edits while offline",
      url: "https://github.com/example/app/issues/44",
    });
  });
});

describe("waits", () => {
  test("a running node waits only on the failed dependency, not on the merged, skipped or passed ones", () => {
    const timeline = timelineOf(
      {
        "issue:1": node("Dependent", "running"),
        "issue:2": node("Failed dependency", "failed"),
        "issue:3": node("Merged dependency", "merged"),
        "issue:4": node("Skipped dependency", "skipped"),
        "issue:6": node("Passed dependency", "passed"),
        "issue:5": node("Feeder", "running"),
      },
      {
        "issue:2->issue:1": { kind: "depends_on" },
        "issue:3->issue:1": { kind: "depends_on" },
        "issue:4->issue:1": { kind: "depends_on" },
        "issue:6->issue:1": { kind: "depends_on" },
        "issue:5->issue:1": { kind: "feeds" },
      },
    );
    const context = nodeContext(timeline, "issue:1", []);
    expect(context?.dependsOn.map(({ id }) => id).sort()).toEqual([
      "issue:2",
      "issue:3",
      "issue:4",
      "issue:6",
    ]);
    expect(context?.follows.map(({ id }) => id)).toEqual(["issue:5"]);
    expect(context?.waitsOn).toEqual([
      { kind: "node", node: { id: "issue:2", label: "Failed dependency", status: "failed" } },
    ]);
  });

  test("an open hazard of the node counts, and a resolved one or one of another node does not", () => {
    const timeline = timelineOf({ "issue:1": node("Running", "running") });
    const context = nodeContext(timeline, "issue:1", [
      hazard("h1", "issue:1", "open", "Edits can be lost"),
      hazard("h2", "issue:1", "resolved", "Disk was full"),
      hazard("h3", "issue:9", "open", "Another node"),
    ]);
    expect(context?.waitsOn).toEqual([
      expect.objectContaining({ kind: "hazard", text: expect.stringContaining("Edits can be lost") }),
    ]);
  });

  test("pending CI, a council without a verdict and an open PR each give one entry", () => {
    const timeline = timelineOf({
      "issue:1": node("Running", "running", {
        ci: { state: "pending", url: "https://ci.example/run/1", head_sha: SHA },
        council: { round: 1, cap: 3, head_sha: SHA },
        pr: { number: 12, url: "https://github.com/example/app/pull/12", head_sha: SHA, state: "open" },
      }),
      "issue:2": node("Quiet", "running", {
        ci: { state: "passed", head_sha: SHA },
        council: { round: 1, verdict: "PASS", head_sha: SHA },
        pr: { number: 13, url: "https://github.com/example/app/pull/13", head_sha: SHA, state: "merged" },
      }),
    });
    const waits = nodeContext(timeline, "issue:1", [])?.waitsOn ?? [];
    expect(waits).toHaveLength(3);
    expect(waits).toContainEqual({ kind: "ci", url: "https://ci.example/run/1" });
    expect(waits).toContainEqual({ kind: "council" });
    expect(waits).toContainEqual({
      kind: "pr",
      number: 12,
      url: "https://github.com/example/app/pull/12",
    });
    expect(nodeContext(timeline, "issue:2", [])?.waitsOn).toEqual([]);
  });

  test("a finished node has no waits, even when its PR is still open", () => {
    const timeline = timelineOf({
      "issue:1": node("Failed", "failed", {
        pr: { number: 12, url: "https://github.com/example/app/pull/12", head_sha: SHA, state: "open" },
      }),
    });
    expect(nodeContext(timeline, "issue:1", [])?.waitsOn).toEqual([]);
  });
});

describe("why and now", () => {
  test("without a link, why is the epic's goal, and without a string goal it is the epic's title", () => {
    const timeline = timelineOf({ "issue:1": node("Queue edits", "running") });
    const context = nodeContext(timeline, "issue:1", []);
    expect(context?.why.text).toBe("Ship the thing");
    expect(context?.why.url).toBeUndefined();

    const withoutGoal = timelineOf({ "issue:1": node("Queue edits", "running") }, {}, {
      ...EPIC,
      charter: { goal: 42 },
    });
    expect(nodeContext(withoutGoal, "issue:1", [])?.why.text).toBe("Synthetic epic");
  });

  test("working with a tool entry shows its text and time, and not working shows the activity", () => {
    const context: NodeContext = {
      status: "running",
      role: undefined,
      model: undefined,
      epic: { title: "Synthetic epic", url: "https://github.com/example/app/issues/7" },
      wave: undefined,
      follows: [],
      dependsOn: [],
      now: { text: "Activity text", ts: undefined },
      why: { text: "Queue edits", url: undefined },
      waitsOn: [],
    };
    const entries: SessionEntry[] = [
      { id: "e1", role: "tool", text: "Read src/a.ts", truncated: false, ts: "2027-01-01T10:00:05.000Z" },
      { id: "e2", role: "assistant", text: "Done", truncated: false, ts: "2027-01-01T10:00:07.000Z" },
      { id: "e3", role: "tool", text: "Run bun test", truncated: false, ts: "2027-01-01T10:00:09.000Z" },
    ];
    expect(nowOf(context, entries, true)).toEqual({
      text: "Run bun test",
      ts: "2027-01-01T10:00:09.000Z",
    });
    expect(nowOf(context, entries, false)).toEqual(context.now);
    // Working without a tool line falls back to what the node says.
    expect(nowOf(context, [], true)).toEqual(context.now);
  });

  test("on the golden epic, activity wins over the last event, and without activity the last event counts", () => {
    const timeline = new Timeline(events);
    const withActivity = nodeContext(timeline, "issue:46", hazards);
    if (!withActivity) throw new Error("issue:46 is missing");
    expect(nowOf(withActivity, [], false)).toMatchObject({
      text: "Moved to the backlog",
    });

    // issue:44 has no activity. Its last event is "Thread finished" at 12:31:04.220.
    const lastEvent = nodeContext(timeline, "issue:44", hazards);
    if (!lastEvent) throw new Error("issue:44 is missing");
    expect(nowOf(lastEvent, [], false)).toEqual({
      text: "Thread finished",
      ts: "2026-01-05T12:31:04.220Z",
    });
  });
});

describe("a node that is not known now", () => {
  test("a node that is not in the latest state gives undefined", () => {
    expect(nodeContext(new Timeline(events), "issue:404", hazards)).toBeUndefined();

    // issue:44 is deleted by the last patch. Its layout stays, but its context does not.
    const last = events.at(-1);
    if (!last) throw new Error("no events");
    const deletion = { ...last, seq: 81, patch: { nodes: { "issue:44": null } } };
    const timeline = new Timeline([...events, deletion]);
    expect(timeline.nodes["issue:44"]).toBeDefined();
    expect(nodeContext(timeline, "issue:44", hazards)).toBeUndefined();
  });
});
