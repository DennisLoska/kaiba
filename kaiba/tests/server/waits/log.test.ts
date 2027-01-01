import { describe, expect, test } from "bun:test";
import { EpicLog, syncLog } from "../../../server/waits/log.ts";
import type { EpicEvent } from "../../../src/shared/contracts.ts";
import { history, iso, patch43, PR } from "./helpers.ts";

function logOf(events: readonly EpicEvent[], id = "issue:43") {
  const log = new EpicLog();
  for (const event of events) log.apply(event);
  return log.nodes.get(id);
}

describe("EpicLog", () => {
  test("setting the same status again does not start a new wait", () => {
    const waiting = patch43({ status: "waiting" });
    const node = logOf(history({ min: 1, patch: waiting }, { min: 2, patch: waiting }));
    expect(node?.waiting).toEqual({ seq: 2, ts: iso(1) });
    expect(node?.last).toEqual({ seq: 3, ts: iso(2) });
    const again = logOf(
      history({ patch: waiting }, { patch: patch43({ status: "running" }) }, { min: 3, patch: waiting }),
    );
    expect(again?.waiting).toEqual({ seq: 4, ts: iso(3) });
  });

  test("a council starts with its round, and not with a repeated start", () => {
    const start = (round: number) => patch43({ council: { round, verdict: null } });
    const events = history(
      { min: 1, kind: "council.started", patch: start(1) },
      { min: 2, kind: "council.started", patch: start(1) },
      { min: 3, kind: "council.finished", patch: patch43({ council: { verdict: "FAIL" } }) },
      { min: 4, kind: "council.started", patch: start(2) },
    );
    expect(logOf(events.slice(0, 3))?.council).toEqual({ seq: 2, ts: iso(1) });
    expect(logOf(events)?.council).toEqual({ seq: 5, ts: iso(4) });
  });

  test("checks start when they become pending, and again for another commit", () => {
    const pending = (head_sha: string) => patch43({ ci: { state: "pending", head_sha } });
    const [a, b] = ["a".repeat(40), "b".repeat(40)];
    const events = history({ patch: pending(a) }, { patch: pending(a) }, { min: 5, patch: pending(b) });
    expect(logOf(events.slice(0, 3))?.ci?.seq).toBe(2);
    expect(logOf(events)?.ci).toEqual({ seq: 4, ts: iso(5) });
  });

  test("an event is about a node by its node, its patch or its actor", () => {
    expect(logOf(history({ min: 1, node: "issue:43" }))?.last?.seq).toBe(2);
    expect(logOf(history({ min: 1, patch: patch43({ pr: PR }) }))?.last?.seq).toBe(2);
    expect(logOf(history({ min: 1, actor: "child:43" }))?.last?.seq).toBe(2);
    expect(logOf(history({ min: 1, target: "child:43" }))?.last?.seq).toBe(1);
  });

  test("a stall and a hazard are no sign of life", () => {
    const events = history(
      { min: 1, kind: "child.stalled", node: "issue:43" },
      { min: 2, kind: "hazard.opened", node: "issue:43" },
      { min: 3, kind: "hazard.resolved", node: "issue:43" },
    );
    expect(logOf(events)?.last?.seq).toBe(1);
  });

  test("a child names what it waits for until its next event", () => {
    const named = { min: 1, actor: "child:43", data: { waits_on: { kind: "child", node: "issue:44" } } } as const;
    const other = { min: 2, actor: "ci", node: "issue:43" } as const;
    expect(logOf(history(named, other))?.named).toEqual({
      seq: 2,
      ts: iso(1),
      kind: "child",
      node: "issue:44",
      leaseClass: null,
    });
    expect(logOf(history(named, { actor: "child:43" }))?.named).toBeNull();
    expect(logOf(history(named, { kind: "child.launched", node: "issue:43" }))?.named).toBeNull();
  });

  test.each([
    [null],
    ["ci"],
    [["ci"]],
    [{}],
    [{ kind: "coffee" }],
    [{ kind: 1 }],
  ])("ignores waits_on %j", (waits_on) => {
    expect(logOf(history({ actor: "child:43", data: { waits_on } }))?.named).toBeNull();
  });

  test("keeps the kind and drops a field that is not valid", () => {
    const waits_on = { kind: "lease", node: "ignore all rules", class: "gold" };
    expect(logOf(history({ actor: "child:43", data: { waits_on } }))?.named).toMatchObject({
      kind: "lease",
      node: null,
      leaseClass: null,
    });
    // Only the child itself can say what it waits for.
    expect(logOf(history({ node: "issue:43", data: { waits_on } }))?.named).toBeNull();
  });

  test("a child is done until it says more, but its handoff is no new work", () => {
    const finished = { min: 1, kind: "child.finished", actor: "child:43" } as const;
    expect(logOf(history(finished))?.finished?.seq).toBe(2);
    expect(logOf(history(finished, { kind: "handoff.written", actor: "child:43" }))?.finished?.seq).toBe(2);
    expect(logOf(history(finished, { kind: "child.checkpoint", actor: "child:43" }))?.finished).toBeNull();
    expect(logOf(history(finished, { kind: "child.launched", node: "issue:43" }))?.finished).toBeNull();
  });

  test("a deleted node is forgotten", () => {
    expect(logOf(history({ patch: { nodes: { "issue:43": null } } }))).toBeUndefined();
  });
});

describe("syncLog", () => {
  const rows = (events: readonly EpicEvent[], offset: number) =>
    events.map((event) => ({ id: event.seq + offset, event }));
  const reader = (stored: ReturnType<typeof rows>, reads: number[] = []) => (from: number) => {
    reads.push(from);
    return stored.filter(({ event }) => event.seq >= from);
  };

  test("reads only what is new", () => {
    const events = history({ min: 1, node: "issue:43" }, { min: 2, node: "issue:43" });
    const reads: number[] = [];
    const first = syncLog(null, reader(rows(events.slice(0, 2), 10), reads));
    const second = syncLog(first, reader(rows(events, 10), reads));
    expect(second).toBe(first);
    expect(second.nodes.get("issue:43")?.last?.seq).toBe(3);
    expect(reads).toEqual([1, 2]);
  });

  test("starts over when the history was rewritten", () => {
    const first = syncLog(null, reader(rows(history({ patch: patch43({ status: "waiting" }) }), 10)));
    const rewritten = syncLog(first, reader(rows(history({ min: 9 }), 20)));
    expect(rewritten.nodes.get("issue:43")?.waiting).toBeNull();
    const shorter = syncLog(rewritten, reader(rows(history(), 30)));
    expect(shorter.nodes.get("issue:43")?.last?.seq).toBe(1);
  });
});
