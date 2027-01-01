import { describe, expect, test } from "bun:test";
import { agentRows, agentStatus, matchesSearch, needsAttention } from "../../../src/client/chat/conversations.ts";
import type { EpicDetail } from "../../../src/shared/contracts.ts";
import type { NodeThread, NodeTruth } from "../../../src/shared/truth.ts";

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 10, minute)).toISOString();
const thread = (state: NodeThread["state"], since: number): NodeThread => ({
  host: "t3code",
  url: "t3-thread://v2/example/1",
  title: null,
  role: null,
  state,
  since: at(since),
  updated_at: at(since),
  question: null,
  reset_at: null,
  linked_by: "event",
});
const truth = (status: NodeTruth["status"], seen: NodeThread | null = null): NodeTruth => ({
  status,
  reason: "thread",
  thread: seen,
  pr: null,
});

describe("what an agent does", () => {
  test("its thread knows best, and an idle one says nothing", () => {
    expect(agentStatus(truth("running", thread("asking", 5)))).toEqual({ phase: "asking", since: at(5) });
    expect(agentStatus(truth("waiting", thread("running", 5))).phase).toBe("working");
    expect(agentStatus(truth("failed", thread("idle", 5))).phase).toBe("failed");
    expect(agentStatus(truth("running", thread("idle", 5))).phase).toBe("idle");
    expect(agentStatus(truth("running")).phase).toBe("working");
  });

  test("a finished node is done, also when its thread still asks", () => {
    for (const status of ["merged", "passed", "skipped"] as const) {
      expect(agentStatus(truth(status, thread("asking", 5))).phase).toBe("done");
    }
  });

  test("who waits for too long needs somebody", () => {
    const wait = { since: at(1), level: "stuck" } as const;
    expect(agentStatus(truth("waiting"), wait)).toEqual({ phase: "stuck", since: at(1) });
    expect(needsAttention("stuck")).toBe(true);
    expect(agentStatus(truth("waiting"), { ...wait, level: "waiting" }).phase).toBe("waiting");
    expect(needsAttention("waiting")).toBe(false);
  });
});

describe("the list", () => {
  const nodes: Record<string, NodeTruth> = {
    "issue:1": truth("merged", thread("idle", 10)),
    "issue:2": truth("merged", thread("idle", 20)),
    "issue:3": truth("running", thread("running", 9)),
    "issue:4": truth("running", thread("running", 3)),
    "issue:5": truth("running", thread("limited", 8)),
    "issue:6": truth("running", thread("asking", 9)),
    "issue:7": truth("waiting", thread("idle", 1)),
    "issue:8": truth("pending"),
  };
  const detail = (more: Record<string, unknown> = {}) =>
    ({
      state: {
        epic_id: "example-app-42",
        nodes: {
          ...Object.fromEntries(
            Object.entries(nodes).map(([id, { status }]) => [id, { type: "issue", label: `Task ${id.slice(6)}`, status }]),
          ),
          "gate:release": { type: "gate", label: "Release", status: "running" },
          ...more,
        },
      },
      truth: { nodes },
      waits: [],
    }) as unknown as EpicDetail;

  test("is in the order: needs somebody, works, waits, done", () => {
    // Who works for the longest time is first, and who finished last is the first of those.
    expect(agentRows(detail()).map(({ ref }) => ref)).toEqual(["#6", "#5", "#4", "#3", "#7", "#2", "#1"]);
  });

  test("leaves out what has no agent or has not begun", () => {
    const ids = agentRows(detail()).map(({ nodeId }) => nodeId);
    expect(ids).not.toContain("gate:release");
    expect(ids).not.toContain("issue:8");
  });

  test("keys are unique over all epics", () => {
    expect(agentRows(detail())[0]?.key).toBe("example-app-42/issue:6");
  });

  test("the search needs every word, in the name, the number or the epic", () => {
    const row = { name: "Add a note store", ref: "#43", nodeId: "issue:43" };
    for (const search of ["", "NOTE", "store 43", "#43", "offline note"]) {
      expect(matchesSearch(row, "Offline mode", search)).toBe(true);
    }
    expect(matchesSearch(row, "Offline mode", "note tabs")).toBe(false);
  });
});
