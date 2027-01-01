import { describe, expect, test } from "bun:test";
import { EpicLog, syncLog } from "../../../server/waits/log.ts";
import type { EpicEvent } from "../../../src/shared/contracts.ts";
import { type Draft, history, iso, patch43, PR } from "./helpers.ts";

function logOf(events: readonly EpicEvent[], id = "issue:43") {
  const log = new EpicLog();
  for (const event of events) log.apply(event);
  return log.nodes.get(id);
}

/** The first event of what each source says, by source. */
const startsOf = (events: readonly EpicEvent[]) =>
  Object.fromEntries((logOf(events)?.causes ?? []).map(({ source, wait }) => [source, wait.first]));

describe("EpicLog", () => {
  test("setting the same status again does not start a new wait", () => {
    const waiting = patch43({ status: "waiting" });
    const events = history({ min: 1, patch: waiting }, { min: 2, patch: waiting });
    expect(startsOf(events)).toEqual({ status: { seq: 2, ts: iso(1) } });
    expect(logOf(events)?.last).toEqual({ seq: 3, ts: iso(2) });
    const again = startsOf(
      history({ patch: waiting }, { patch: patch43({ status: "running" }) }, { min: 3, patch: waiting }),
    );
    expect(again).toEqual({ status: { seq: 4, ts: iso(3) } });
  });

  test("a council starts with its round, and not with a repeated start", () => {
    const start = (round: number) => patch43({ council: { round, verdict: null } });
    const events = history(
      { min: 1, kind: "council.started", patch: start(1) },
      { min: 2, kind: "council.started", patch: start(1) },
      { min: 3, kind: "council.finished", patch: patch43({ council: { verdict: "FAIL" } }) },
      { min: 4, kind: "council.started", patch: start(2) },
    );
    expect(startsOf(events.slice(0, 3))).toEqual({ council: { seq: 2, ts: iso(1) } });
    expect(startsOf(events.slice(0, 4))).toEqual({});
    expect(startsOf(events)).toEqual({ council: { seq: 5, ts: iso(4) } });
  });

  test("checks start when they become pending, and again for another commit", () => {
    const pending = (head_sha: string) => patch43({ ci: { state: "pending", head_sha } });
    const [a, b] = ["a".repeat(40), "b".repeat(40)];
    const events = history({ patch: pending(a) }, { patch: pending(a) }, { min: 5, patch: pending(b) });
    expect(startsOf(events.slice(0, 3))).toMatchObject({ ci: { seq: 2 } });
    expect(startsOf(events)).toEqual({ ci: { seq: 4, ts: iso(5) } });
    expect(logOf(events)?.ci).toEqual({ seq: 4, ts: iso(5) });
  });

  test("an event is about a node by its node, its patch or its actor", () => {
    expect(logOf(history({ min: 1, node: "issue:43" }))?.last?.seq).toBe(2);
    expect(logOf(history({ min: 1, patch: patch43({ pr: PR }) }))?.last?.seq).toBe(2);
    expect(logOf(history({ min: 1, actor: "child:43" }))?.last?.seq).toBe(2);
    expect(logOf(history({ min: 1, target: "child:43" }))?.last?.seq).toBe(1);
  });

  test("a status has the event since which it is that one, and the last that says so", () => {
    const blocked = (min: number, more: Draft = {}): Draft => ({ min, patch: patch43({ status: "blocked" }), ...more });
    const status = (...drafts: Draft[]) => logOf(history(...drafts))?.status;
    expect(status(blocked(1), blocked(2, { actor: "child:43", summary: "Still" }), { min: 3, node: "issue:43" })).toEqual({
      status: "blocked",
      first: { seq: 2, ts: iso(1) },
      last: { seq: 3, ts: iso(2), by: "child:43", summary: "Still" },
      startedAt: iso(0),
    });
    const start = (min: number, actor: Draft["actor"]): Draft => ({ min, actor, patch: patch43({ status: "running" }) });
    expect(status(blocked(1), start(2, "coordinator"), start(3, "child:43"), blocked(4))?.startedAt).toBe(iso(2));
    expect(status(blocked(1), { min: 2, patch: patch43({ status: "running" }) }, blocked(3))?.first.seq).toBe(4);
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
    expect(logOf(history(named, other))?.stated).toEqual({
      kind: "child",
      targets: ["issue:44"],
      hasOthers: false,
      leaseClass: null,
      isNamed: true,
      first: { seq: 2, ts: iso(1) },
      latest: { seq: 2, ts: iso(1) },
    });
    expect(logOf(history(named, { actor: "child:43" }))?.stated).toBeNull();
    expect(logOf(history(named, { kind: "child.launched", node: "issue:43" }))?.stated).toBeNull();
  });

  test.each([
    [null],
    ["ci"],
    [["ci"]],
    [{}],
    [{ kind: "coffee" }],
    [{ kind: 1 }],
  ])("ignores waits_on %j", (waits_on) => {
    expect(logOf(history({ actor: "child:43", data: { waits_on } }))?.stated).toBeNull();
  });

  test("keeps the kind and drops a field that is not valid", () => {
    const waits_on = { kind: "lease", node: "ignore all rules", class: "gold" };
    expect(logOf(history({ actor: "child:43", data: { waits_on } }))?.stated).toMatchObject({
      kind: "lease",
      targets: [],
      leaseClass: null,
    });
    // Only the child itself can say what it waits for.
    expect(logOf(history({ node: "issue:43", data: { waits_on } }))?.stated).toBeNull();
  });

  describe("the same wait, said again,", () => {
    const says = (summary: string, more: Draft = {}): Draft => ({ actor: "child:43", summary, ...more });
    const names = (waits_on: unknown, more: Draft = {}): Draft => ({ actor: "child:43", data: { waits_on }, ...more });
    const shows = (activity: string | null, more: Draft = {}): Draft => ({ patch: patch43({ activity }), ...more });
    const seqs = (...drafts: Draft[]) => {
      const stated = logOf(history(...drafts))?.stated;
      return stated && [stated.first.seq, stated.latest.seq];
    };
    const CI = { kind: "ci" };

    test.each<[string, Draft[], [number, number]]>([
      ["in the data", [names(CI), names(CI)], [2, 3]],
      ["in the text", [says("Waiting for CI"), says("Still waiting for the checks")], [2, 3]],
      ["in the activity", [shows("Waiting for CI"), shows("Still waiting for CI")], [2, 3]],
      ["in the activity, to the letter", [shows("Waiting for CI"), shows("Waiting for CI", { actor: "child:43" })], [2, 3]],
      ["first in the data, then in the text", [names(CI), says("Waiting for CI")], [2, 3]],
      ["first in the text, then in the data", [says("Waiting for CI"), names(CI)], [2, 3]],
      ["first in the activity, then by the child", [shows("Waiting for CI"), says("Waiting for CI"), names(CI)], [2, 4]],
      ["first by the child, then in the activity", [says("Waiting for CI"), shows("Waiting for CI")], [2, 3]],
      ["and the activity is cleared", [shows("Waiting for CI"), says("Waiting for CI"), shows(null)], [2, 3]],
      ["with another event in between", [names(CI), { actor: "ci", node: "issue:43" }, names(CI)], [2, 4]],
    ])("keeps its first event: %s", (_how, drafts, expected) => {
      expect(seqs(...drafts)).toEqual(expected);
    });

    test.each<[string, Draft[], [number, number] | null]>([
      ["another kind", [names(CI), names({ kind: "gpu" }), names(CI)], [4, 4]],
      ["another node", [says("Waiting for #44"), says("Waiting for CI")], [3, 3]],
      ["another lease", [names({ kind: "lease", class: "emulators" }), says("Waiting for the release lease")], [3, 3]],
      ["an event without a wait", [says("Waiting for CI"), says("Pushed a fix"), says("Waiting for CI")], [4, 4]],
      ["it, although an old activity still says so", [shows("Waiting for CI"), says("Pushed a fix")], null],
      ["a new activity of another wait", [says("Waiting for CI"), shows("Waiting for #44")], [3, 3]],
      ["a new launch", [shows("Waiting for CI"), { kind: "child.launched", node: "issue:43" }], null],
    ])("ends with %s", (_how, drafts, expected) => {
      expect(seqs(...drafts)).toEqual(expected);
    });

    test("what the child names counts more than a later activity", () => {
      const log = logOf(history(names(CI), shows("Waiting for #44")));
      expect(log?.stated).toMatchObject({ kind: "ci", first: { seq: 2 } });
    });

    test("an event without a wait that sets the activity to one names it", () => {
      const both = says("Pushed a fix", { patch: patch43({ activity: "Waiting for CI" }) });
      expect(seqs(both, both)).toEqual([2, 3]);
    });
  });

  test("a child is done until it says more, but its handoff is no new work", () => {
    const finished = { min: 1, kind: "child.finished", actor: "child:43" } as const;
    const done = { finished: { seq: 2, ts: iso(1) } };
    expect(startsOf(history(finished))).toEqual(done);
    expect(startsOf(history(finished, { kind: "handoff.written", actor: "child:43" }))).toEqual(done);
    expect(startsOf(history(finished, { kind: "child.checkpoint", actor: "child:43" }))).toEqual({});
    expect(startsOf(history(finished, { kind: "child.launched", node: "issue:43" }))).toEqual({});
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
    expect(rewritten.nodes.get("issue:43")?.causes).toEqual([]);
    const shorter = syncLog(rewritten, reader(rows(history(), 30)));
    expect(shorter.nodes.get("issue:43")?.last?.seq).toBe(1);
  });
});
