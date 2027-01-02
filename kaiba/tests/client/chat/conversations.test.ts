import { describe, expect, test } from "bun:test";
import { agentRows, agentStatus, needsAttention, orchestratorRow } from "../../../src/client/chat/conversations.ts";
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

  test("an agent has the name and the role of its session, and else those of its node", () => {
    const named = (title: string | null, role: string | null) => {
      const seen = { ...thread("running", 9), title, role };
      const all = { "issue:3": truth("running", seen) };
      const node = { type: "issue", label: "Task 3", status: "running", role: "implementer" };
      const { state } = detail({ "issue:3": node });
      const [row] = agentRows({ state, truth: { ...detail().truth, nodes: all }, waits: [] } as unknown as EpicDetail).filter(
        ({ nodeId }) => nodeId === "issue:3",
      );
      return [row?.role, row?.name, row?.label];
    };
    expect(named("tester: red tests for the store", "tester")).toEqual(["tester", "red tests for the store", "Task 3"]);
    expect(named("fix: the store", null)).toEqual(["implementer", "fix: the store", "Task 3"]);
    expect(named(null, null)).toEqual(["implementer", "Task 3", "Task 3"]);
  });

  test("the type of a node says its role when nobody else does", () => {
    const rows = agentRows(detail({ "scout:store": { type: "scout", label: "Storage", status: "running" } }));
    expect(rows.find(({ nodeId }) => nodeId === "scout:store")?.role).toBe("scout");
    expect(rows.find(({ nodeId }) => nodeId === "issue:3")?.role).toBeNull();
  });

  test("an agent says which provider hosts its thread", () => {
    const rows = agentRows(detail());
    expect(rows.find(({ nodeId }) => nodeId === "issue:3")?.provider).toBe("t3code");
    // A finished node keeps the host of its last thread.
    expect(rows.find(({ nodeId }) => nodeId === "issue:1")?.provider).toBe("t3code");
  });

  test("an agent without a thread has no provider", () => {
    const state = { epic_id: "example-app-42", nodes: { "issue:9": { type: "issue", label: "Task 9", status: "running" } } };
    const [row] = agentRows({ state, truth: { nodes: { "issue:9": truth("running") } }, waits: [] } as unknown as EpicDetail);
    expect(row).toMatchObject({ nodeId: "issue:9", provider: null });
  });
});

describe("the orchestrator", () => {
  const row = (coordinator: NodeThread | null, status = "active", orchestrator_url?: string) =>
    orchestratorRow({
      state: { epic_id: "example-app-42", epic: { title: "Offline mode", orchestrator_url } },
      truth: { coordinator, epic: { status, closed_at: null } },
    } as unknown as EpicDetail);
  const boss = { ...thread("asking", 5), title: "orchestrator: Offline mode, wave 2", role: "orchestrator" };

  test("has its role, its session's name and an address of its own", () => {
    expect(row(boss)).toEqual({
      key: "example-app-42/orchestrator",
      epicId: "example-app-42",
      nodeId: "orchestrator",
      name: "Offline mode, wave 2",
      label: "Offline mode",
      role: "orchestrator",
      ref: "",
      phase: "asking",
      since: at(5),
      word: null,
      provider: "t3code",
    });
    // One from before the rule about names is the orchestrator just as well.
    expect(row({ ...boss, title: "Ship it", role: null })).toMatchObject({ name: "Ship it", role: "orchestrator" });
  });

  test("rests between its turns, and is done with its epic", () => {
    expect(row({ ...boss, state: "idle" }).phase).toBe("idle");
    expect(row(boss, "closed").phase).toBe("done");
  });

  test("that nobody has found still has a place, and no provider", () => {
    for (const status of ["active", "closed"]) {
      expect(row(null, status)).toMatchObject({
        name: "Offline mode",
        role: "orchestrator",
        since: null,
        word: "Not found",
        provider: null,
      });
    }
  });

  test("that its epic records is known, also where nobody observes it", () => {
    // The server observes no thread of an epic that is over.
    expect(row(null, "closed", "t3-thread://v2/example/42")).toMatchObject({ phase: "done", word: null });
    expect(row(null, "active", "t3-thread://v2/example/42")).toMatchObject({ phase: "idle", word: "State unknown" });
  });
});
