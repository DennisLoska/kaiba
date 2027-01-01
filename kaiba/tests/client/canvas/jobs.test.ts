import { describe, expect, test } from "bun:test";
import { isActive, liveJobs } from "../../../src/client/canvas/jobs.ts";
import { Timeline } from "../../../src/client/replay/timeline.ts";
import {
  type EpicEvent,
  type EpicNode,
  type EventKind,
  type NodeStatus,
  TERMINAL_NODE_STATUSES,
} from "../../../src/shared/contracts.ts";
import { GOLDEN, readJsonl } from "../../fixtures.ts";
import { wait } from "../waits.ts";

const running = { url: "t3-thread://v2/example/1", status: "running" };

function node(status: NodeStatus, extra: Partial<EpicNode> = {}): EpicNode {
  return { type: "issue", label: "Issue", status, ...extra };
}

function event(seq: number, kind: EventKind, ts: string, nodeId?: string): EpicEvent {
  return {
    v: 1,
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    epic_id: "example-app-42",
    seq,
    ts,
    kind,
    actor: "coordinator",
    node: nodeId,
    severity: "info",
    summary: `event ${seq}`,
    provenance: "live",
    patch: {},
    data: {},
  };
}

describe("isActive", () => {
  test("a running node is active", () => {
    expect(isActive(node("running"))).toBe(true);
  });

  test("a waiting node with a running thread is active", () => {
    expect(isActive(node("waiting", { thread: running }))).toBe(true);
  });

  test("a waiting node with a council round and no verdict is active", () => {
    expect(isActive(node("waiting", { council: { round: 1 } }))).toBe(true);
  });

  test("a waiting node whose thread is done and whose verdict is PASS is not active", () => {
    const done = node("waiting", {
      thread: { url: running.url, status: "completed" },
      council: { round: 1, verdict: "PASS" },
    });
    expect(isActive(done)).toBe(false);
  });

  test("a terminal node is not active, even with a running thread", () => {
    for (const status of TERMINAL_NODE_STATUSES) {
      expect(isActive(node(status, { thread: running }))).toBe(false);
    }
  });

  test("a pending node without a thread is not active", () => {
    expect(isActive(node("pending"))).toBe(false);
  });

  test("a blocked node with a running thread is active", () => {
    expect(isActive(node("blocked", { thread: running }))).toBe(true);
  });
});

describe("liveJobs", () => {
  test("keeps the given order and puts phases last", () => {
    const nodes = {
      "phase:execution": node("running", { type: "phase", label: "Execution" }),
      "issue:43": node("running"),
      "issue:44": node("running"),
      "issue:45": node("passed"),
    };
    const order = ["phase:execution", "issue:45", "issue:44", "issue:43"];
    const jobs = liveJobs(nodes, order, [], 0);
    expect(jobs.map(({ id }) => id)).toEqual(["issue:44", "issue:43", "phase:execution"]);
  });

  test("skips ids in the order that have no node", () => {
    const nodes = { "issue:44": node("running") };
    const jobs = liveJobs(nodes, ["issue:missing", "issue:44"], [], 0);
    expect(jobs.map(({ id }) => id)).toEqual(["issue:44"]);
  });

  test("the event is the node's last one at or before seq", () => {
    const nodes = { "issue:43": node("running") };
    const events = [
      event(1, "child.launched", "2026-01-05T09:37:00.000Z", "issue:43"),
      event(2, "ci.started", "2026-01-05T09:40:00.000Z", "issue:44"),
      event(3, "ci.started", "2026-01-05T09:41:00.000Z", "issue:43"),
      event(5, "ci.finished", "2026-01-05T09:45:00.000Z", "issue:43"),
    ];
    const seqAt = (seq: number) => liveJobs(nodes, ["issue:43"], events, seq)[0]?.event?.seq;
    expect(seqAt(0)).toBeUndefined();
    expect(seqAt(2)).toBe(1);
    expect(seqAt(4)).toBe(3);
    expect(seqAt(5)).toBe(5);
    expect(seqAt(9)).toBe(5);
  });

  test("since is the start of the node", () => {
    const nodes = { "issue:43": node("running", { started_at: "2026-01-05T09:37:00.644Z" }) };
    const events = [event(1, "child.launched", "2026-01-05T09:30:00.000Z", "issue:43")];
    const [job] = liveJobs(nodes, ["issue:43"], events, 1);
    expect(job?.since).toBe("2026-01-05T09:37:00.644Z");
  });

  test("since falls back to the launch of the thread", () => {
    const nodes = { "issue:43": node("running") };
    const events = [event(1, "child.launched", "2026-01-05T09:37:00.000Z", "issue:43")];
    const [job] = liveJobs(nodes, ["issue:43"], events, 1);
    expect(job?.since).toBe("2026-01-05T09:37:00.000Z");
  });

  test("every kind that starts the work of a node counts, and the last one wins", () => {
    const nodes = { "issue:43": node("running") };
    const sinceAfter = (kind: EventKind) => {
      const events = [
        event(1, "child.launched", "2026-01-05T09:37:00.000Z", "issue:43"),
        event(2, kind, "2026-01-05T09:50:00.000Z", "issue:43"),
      ];
      return liveJobs(nodes, ["issue:43"], events, 2)[0]?.since;
    };
    for (const kind of [
      "epic.started",
      "epic.phase",
      "child.launched",
      "scout.started",
      "architect.started",
      "release.started",
      "deploy.started",
      "acceptance.started",
    ] as const) {
      expect(sinceAfter(kind)).toBe("2026-01-05T09:50:00.000Z");
    }
    // These happen in the middle of the work.
    for (const kind of ["council.started", "ci.started", "wave.started", "note"] as const) {
      expect(sinceAfter(kind)).toBe("2026-01-05T09:37:00.000Z");
    }
  });

  test("since is undefined without a start or a launch at or before seq", () => {
    const nodes = { "issue:43": node("running") };
    const events = [event(4, "child.launched", "2026-01-05T09:37:00.000Z", "issue:43")];
    const [before] = liveJobs(nodes, ["issue:43"], events, 3);
    const [none] = liveJobs(nodes, ["issue:43"], [], 3);
    expect(before?.since).toBeUndefined();
    expect(none?.since).toBeUndefined();
  });
});

describe("liveJobs with waits", () => {
  const nodes = {
    "phase:execution": node("running", { type: "phase" }),
    "issue:43": node("waiting"),
    "issue:44": node("running"),
    "issue:45": node("waiting"),
  };
  const order = Object.keys(nodes);
  const ids = (...waits: Parameters<typeof liveJobs>[4][]) =>
    liveJobs(nodes, order, [], 0, ...waits).map(({ id }) => id);

  test("a node that waits is listed, although no agent works on it", () => {
    expect(ids()).toEqual(["issue:44", "phase:execution"]);
    expect(ids([wait({ node: "issue:43", on: "ci" })])).toEqual([
      "issue:43",
      "issue:44",
      "phase:execution",
    ]);
  });

  test("one that only the coordinator can go on with is not, unless agents work", () => {
    const handedOver = wait({ node: "issue:43", on: "coordinator" });
    expect(ids([handedOver])).toEqual(["issue:44", "phase:execution"]);
    expect(ids([{ ...handedOver, agents: 1 }])).toContain("issue:43");
  });

  test("a node whose agent has a question is listed, also without a wait", () => {
    const jobs = liveJobs(nodes, order, [], 0, [], (id) => id === "issue:43");
    expect(jobs.map(({ id }) => id)).toEqual(["issue:43", "issue:44", "phase:execution"]);
  });

  test("each job knows its wait", () => {
    const council = wait({ node: "issue:44" });
    const jobs = liveJobs(nodes, order, [], 0, [council]);
    expect(jobs.map(({ wait }) => wait)).toEqual([council, undefined]);
  });
});

describe("liveJobs over the golden epic", () => {
  test("at seq 36 the active jobs and their latest events", async () => {
    const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    const timeline = new Timeline(events);
    const nodes = timeline.stateAt(36)?.nodes ?? {};
    const order = ["phase:execution", "issue:43", "issue:44", "issue:45", "issue:46"];
    const jobs = liveJobs(nodes, order, timeline.events, 36);
    expect(jobs.map(({ id }) => id)).toEqual(["issue:44", "issue:45", "phase:execution"]);
    expect(jobs.map(({ event }) => event?.seq)).toEqual([34, 36, 33]);
    expect(jobs.map(({ since }) => since)).toEqual([
      "2026-01-05T10:54:00.658Z",
      "2026-01-05T10:54:04.795Z",
      "2026-01-05T09:36:00.370Z",
    ]);
  });
});
