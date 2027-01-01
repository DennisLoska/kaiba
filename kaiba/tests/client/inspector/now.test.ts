import { describe, expect, test } from "bun:test";
import { differenceInWords, type NowFacts, nowInWords, startsAfter } from "../../../src/client/inspector/now.ts";
import type { EpicNode, NodeStatus } from "../../../src/shared/contracts.ts";
import type { Blocker } from "../../../src/shared/health.ts";
import type { NodeThread, NodeTruth } from "../../../src/shared/truth.ts";
import { later, SINCE, wait } from "../waits.ts";

const node = (status: NodeStatus, extra: Partial<EpicNode> = {}): EpicNode => ({ type: "issue", label: "Issue", status, ...extra });
const truth = (status: NodeStatus, state: NodeThread["state"], extra: Partial<NodeThread> = {}, reason: NodeTruth["reason"] = "thread"): NodeTruth => ({
  status,
  reason,
  pr: null,
  thread: {
    host: "t3code",
    url: "t3-thread://v2/example/1",
    title: null,
    role: null,
    state,
    since: SINCE,
    updated_at: SINCE,
    question: null,
    reset_at: null,
    linked_by: "event",
    ...extra,
  },
});
const blocker = (kind: Blocker["kind"], summary: string): Blocker => ({ id: kind, node: "issue:45", kind, since: SINCE, summary });
const event = (summary: string, change?: object) => ({ summary, node: "issue:45", patch: change ? { nodes: { "issue:45": change } } : {} }) as NowFacts["event"];
const say = (facts: Partial<NowFacts> & Pick<NowFacts, "node">) =>
  nowInWords({ event: event("Round 1 started"), now: later(20), nameOf: () => undefined, ...facts });

describe("the sentence about now", () => {
  const question = {
    id: "q",
    asked_at: SINCE,
    questions: [{ header: "Storage", question: "Which store?", options: [], multi: false }],
  };

  test.each<[string, Partial<NowFacts> & Pick<NowFacts, "node">, string, string | undefined]>([
    ["a question comes before everything else", { node: node("waiting"), truth: truth("waiting", "asking", { question }), wait: wait({ on: "user" }) }, "Asks: Which store?", "warning"],
    ["a question that nobody could read", { node: node("waiting"), truth: truth("waiting", "asking") }, "Asks: its agent has a question", "warning"],
    ["a limit", { node: node("blocked"), truth: truth("blocked", "limited") }, "Its usage limit is used up", "warning"],
    ["a failed run", { node: node("blocked"), truth: truth("blocked", "failed") }, "The last run of its agent failed", "stuck"],
    ["a wait", { node: node("waiting"), wait: wait({ agents: 2 }) }, "Waits for Council round 2, 2 agents working", "waiting"],
    ["a wait for too long", { node: node("waiting"), wait: wait({ level: "stuck" }) }, "Stuck: waits for Council round 2, quiet for 20m", "stuck"],
    ["what is free to go on", { node: node("waiting"), blocker: blocker("released", "All has ended: #44") }, "All has ended: #44", "warning"],
    ["what is blocked", { node: node("blocked"), blocker: blocker("blocked", "No key") }, "No key", "stuck"],
    ["work that the log does not know", { node: node("running"), truth: truth("running", "running") }, "Its agent has been working for 20m", undefined],
    ["a stop that the log does not know", { node: node("waiting"), truth: truth("waiting", "idle") }, "Its agent has been idle for 20m", "waiting"],
    ["the activity", { node: node("running", { activity: "Writes tests" }), event: event("Child launched", { activity: "Writes tests" }) }, "Writes tests", undefined],
    ["an event after the activity", { node: node("running", { activity: "Writes tests" }) }, "Round 1 started", undefined],
    ["the last event", { node: node("running") }, "Round 1 started", undefined],
    ["what is blocked in a replay", { node: node("blocked") }, "Round 1 started", "stuck"],
    ["what has not begun", { node: node("pending"), after: ["#43", "#44"] }, "Starts after #43 and #44", undefined],
    ["what waits for many", { node: node("pending"), after: ["#1", "#2", "#3", "#4"] }, "Starts after #1, #2 and 2 more", undefined],
    ["what nobody has begun", { node: node("pending") }, "Has not started yet", undefined],
    ["the end, whatever its thread does", { node: node("merged"), event: event("PR #5 merged"), truth: truth("merged", "asking") }, "PR #5 merged", undefined],
    ["a merge that the log does not know", { node: node("merged"), truth: truth("merged", "idle", {}, "pr") }, "Merged on GitHub", undefined],
    ["a closed issue that the log does not know", { node: node("passed"), truth: truth("passed", "idle", {}, "issue") }, "Its issue is closed as completed", undefined],
    ["an end without an event", { node: node("passed"), event: undefined }, "Done", undefined],
  ])("%s", (_name, facts, text, level) => {
    expect(say(facts)).toEqual({ text, level } as ReturnType<typeof say>);
  });
});

describe("the line about the log", () => {
  test("says why the status is another one", () => {
    expect(differenceInWords("blocked", truth("running", "running"))).toBe("Running: its agent works, the log still says blocked");
    expect(differenceInWords("running", truth("waiting", "idle"))).toBe("Waiting: its agent does nothing, the log still says running");
    expect(differenceInWords("waiting", { ...truth("merged", "idle"), reason: "pr" })).toBe(
      "Merged: its pull request is merged, the log still says waiting",
    );
    expect(differenceInWords("pending", { ...truth("passed", "idle"), reason: "issue", thread: null })).toBe(
      "Passed: its issue is closed, the log still says pending",
    );
  });

  test("is not there when both agree, or when nothing is observed", () => {
    expect(differenceInWords("running", undefined)).toBeUndefined();
    expect(differenceInWords("running", truth("running", "running"))).toBeUndefined();
    expect(differenceInWords("merged", { ...truth("running", "running"), reason: "event" })).toBeUndefined();
  });
});

test("a node starts after what is still open before it, and not after what only feeds it", () => {
  const nodes = { a: node("merged"), b: node("running"), c: node("pending"), d: node("running"), e: node("pending") };
  const edges = { "a->e": { kind: "depends_on" }, "b->e": { kind: "gates" }, "c->e": { kind: "depends_on" }, "d->e": { kind: "feeds" } } as const;
  expect(startsAfter("e", nodes, edges, (id) => id.toUpperCase())).toEqual(["B", "C"]);
});
