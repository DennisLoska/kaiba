import { describe, expect, test } from "bun:test";
import { healthAt, observedNode, observedNodes } from "../../../src/client/replay/observed.ts";
import { Timeline } from "../../../src/client/replay/timeline.ts";
import type { EpicEvent, EpicNode, EpicState } from "../../../src/shared/contracts.ts";
import type { EpicTruth, NodeThread, NodeTruth } from "../../../src/shared/truth.ts";
import { GOLDEN, readJsonl } from "../../fixtures.ts";

const AT = "2026-01-05T10:00:00.000Z";
const EPIC = { status: "active", closed_at: null } as const;
const url = "t3-thread://v2/example/1";
const node = (extra: Partial<EpicNode> = {}): EpicNode => ({ type: "issue", label: "Issue", status: "blocked", ...extra });
const thread = (state: NodeThread["state"]): NodeThread => ({
  host: "t3code",
  url,
  title: null,
  role: null,
  state,
  since: AT,
  updated_at: AT,
  question: null,
  reset_at: null,
  linked_by: "event",
});
const truth = (extra: Partial<NodeTruth> = {}): NodeTruth => ({
  status: "running",
  reason: "thread",
  thread: null,
  pr: null,
  ...extra,
});

describe("the observed node", () => {
  test("has the observed status", () => {
    expect(observedNode(node(), truth()).status).toBe("running");
    expect(observedNode(node(), truth({ status: "merged", reason: "pr" })).status).toBe("merged");
  });

  test("is the same object where nothing differs, so nothing is drawn again", () => {
    const logged = node({ thread: { url, status: "completed" } });
    expect(observedNode(logged, undefined)).toBe(logged);
    expect(observedNode(logged, truth({ status: "blocked", thread: thread("idle") }))).toBe(logged);
    const all = { a: logged };
    const same: EpicTruth = { epic: EPIC, nodes: { a: truth({ status: "blocked" }) }, coordinator: null, read_at: AT, unread: [] };
    expect(observedNodes(all, same)).toBe(all);
    expect(observedNodes(all, undefined)).toBe(all);
  });

  test("keeps the status of the log when that is where the answer has it from, as it can be older", () => {
    expect(observedNode(node({ status: "merged" }), truth({ status: "running", reason: "event" })).status).toBe("merged");
  });

  test("knows whether its thread runs, which decides about jobs and edges", () => {
    const logged = node({ status: "waiting", thread: { url, status: "running" } });
    expect(observedNode(logged, truth({ status: "waiting", thread: thread("idle") })).thread?.status).toBe("idle");
    const ended = node({ status: "waiting", thread: { url, status: "completed" } });
    expect(observedNode(ended, truth({ thread: thread("running") })).thread?.status).toBe("running");
  });

  test("has the state and the checks of its own PR, and of no other one", () => {
    const sha = "7726b0e1e645f66dafdb24b1290915cff551945f";
    const logged = node({ pr: { number: 5, url: "https://x.test/5", head_sha: sha, state: "open" }, ci: { state: "pending", url: "https://x.test/ci" } });
    const pr = { number: 5, url: "https://x.test/5", state: "merged", checks: "passed", synced_at: AT } as const;
    const seen = observedNode(logged, truth({ pr }));
    expect(seen.pr).toEqual({ number: 5, url: "https://x.test/5", head_sha: sha, state: "merged" });
    expect(seen.ci).toEqual({ state: "passed", url: "https://x.test/ci" });
    expect(observedNode(logged, truth({ pr: { ...pr, number: 6 } })).pr).toBe(logged.pr);
    expect(observedNode(logged, truth({ pr: { ...pr, checks: "none" } })).ci).toBe(logged.ci);
  });

  test("never goes back to what was true before the log had it as done", () => {
    const sha = "7726b0e1e645f66dafdb24b1290915cff551945f";
    const old = { number: 5, url: "https://x.test/5", state: "open", checks: "pending", synced_at: AT } as const;
    const pr = { number: 5, url: "https://x.test/5", head_sha: sha, state: "merged" } as const;
    const merged = node({ status: "merged", pr, ci: { state: "passed" }, thread: { url, status: "completed" } });
    expect(observedNode(merged, truth({ pr: old, thread: thread("running") }))).toBe(merged);
    // Merged by the coordinator, and the node goes on.
    const goesOn = node({ status: "running", pr, ci: { state: "passed" } });
    expect(observedNode(goesOn, truth({ reason: "event", pr: old }))).toBe(goesOn);
  });

  test("leaves the log as it was", () => {
    const logged = node();
    observedNodes({ a: logged }, { epic: EPIC, nodes: { a: truth() }, coordinator: null, read_at: AT, unread: [] });
    expect(logged.status).toBe("blocked");
  });
});

describe("the health at a moment", () => {
  const events = readJsonl(`${GOLDEN}/events.jsonl`) as Promise<EpicEvent[]>;
  const at = async (seq: number) => {
    const timeline = new Timeline(await events);
    return healthAt(timeline.stateAt(seq) as EpicState, timeline.events);
  };

  test("names the node that was blocked, since when and why", async () => {
    const blocked = (await events).find(({ patch }) => JSON.stringify(patch).includes('"blocked"'));
    if (!blocked?.node) throw new Error("no blocked node in the fixture");
    const health = await at(blocked.seq);
    expect(health.blockers).toEqual([
      { id: `blocked:${blocked.node}`, node: blocked.node, kind: "blocked", since: blocked.ts, summary: blocked.summary },
    ]);
    // Nothing else ran at that moment.
    expect(health.running).toBe(0);
    expect(health.state).toBe("blocked");
  });

  test("is in progress before that, and done at the end", async () => {
    expect((await at(12)).state).toBe("running");
    const end = await at(80);
    expect([end.state, end.blockers, end.done === end.total]).toEqual(["done", [], true]);
  });

  test("goes on while something else runs", () => {
    const state = {
      seq: 2,
      updated_at: AT,
      epic: { status: "active" },
      nodes: { "issue:1": node(), "issue:2": node({ status: "running" }), "phase:x": node({ type: "phase" }) },
    } as unknown as EpicState;
    const health = healthAt(state, []);
    expect(health.state).toBe("running");
    expect(health.blockers.map((each) => each.node)).toEqual(["issue:1"]);
  });
});
