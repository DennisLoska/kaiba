import { describe, expect, test } from "bun:test";
import type { T3Thread } from "../../../server/sessions/t3-reader.ts";
import type { SeenPr } from "../../../server/truth/pr.ts";
import { type NodeFacts, statusOf, toThread } from "../../../server/truth/status.ts";
import type { LoggedStatus } from "../../../server/waits/log.ts";
import type { Actor, EpicNode, NodeStatus } from "../../../src/shared/contracts.ts";
import { at, iso, PR } from "../waits/helpers.ts";
import { t3Thread } from "./helpers.ts";

const ended = (min: number, status = "completed", failure: unknown = null) =>
  ({ run: { status, startedAt: iso(0), endedAt: iso(min), failure } }) as Partial<T3Thread>;
const failed = (min: number, name = "provider_error", resetAt: string | null = null) =>
  ended(min, "failed", { class: name, resetAt });
const merged = (min: number | null): SeenPr => ({
  state: "merged",
  checks: "passed",
  mergedAt: min === null ? null : iso(min),
  syncedAt: iso(30),
});

/** The status after the event said `status` in minute 10, seen in minute 30. */
function see(status: NodeStatus, extra: { thread?: Partial<T3Thread>; by?: Actor; started?: number; pr?: "open" | "merged" } & Partial<Pick<NodeFacts, "issue">> & { seen?: SeenPr } = {}) {
  const { thread, by = "child:43", started, pr, seen, issue = null } = extra;
  const node = { type: "issue", label: "Store", status, ...(pr && { pr: { ...PR, state: pr } }) } as EpicNode;
  const mark = { seq: 2, ts: iso(10) };
  const logged: LoggedStatus = { status, first: mark, last: { ...mark, by, summary: "" }, startedAt: started === undefined ? null : iso(started) };
  const shown = thread ? toThread(t3Thread(thread), "t3-thread://v2/here/thread-43", "event") : null;
  const { status: shownStatus, reason } = statusOf({ node, logged, thread: shown, pr: seen ?? null, issue, now: at(30) });
  return [shownStatus, reason] as const;
}

describe("the first rule that fits", () => {
  const asks = { question: { id: "q", askedAt: iso(5), questions: [] }, runningSince: iso(4) };
  const works = { runningSince: iso(11) };
  const closed = { isCompleted: true, closedAt: iso(20) };

  test.each<[string, ReturnType<typeof see>, ReturnType<typeof see>]>([
    ["1: merged stays", see("merged", { thread: works }), ["merged", "event"]],
    ["1: passed stays", see("passed", { thread: asks }), ["passed", "event"]],
    ["1: skipped stays", see("skipped", { thread: failed(20) }), ["skipped", "event"]],
    ["2: the open PR is merged", see("waiting", { pr: "open", seen: merged(12) }), ["merged", "pr"]],
    ["2: also before the last event", see("waiting", { pr: "open", seen: merged(9) }), ["merged", "pr"]],
    ["2: before a question", see("waiting", { pr: "open", seen: merged(12), thread: asks }), ["merged", "pr"]],
    ["2: the coordinator set it back", see("running", { pr: "open", seen: merged(9), by: "coordinator", started: 10 }), ["running", "event"]],
    ["2: the coordinator said so before the merge", see("running", { pr: "open", seen: merged(12), by: "coordinator", started: 10 }), ["merged", "pr"]],
    ["2: and then its agent reported", see("waiting", { pr: "open", seen: merged(8), started: 9 }), ["waiting", "event"]],
    ["2: the start of the work that was merged", see("waiting", { pr: "open", seen: merged(9), started: 1 }), ["merged", "pr"]],
    ["2: a child cannot set it back", see("running", { pr: "open", seen: merged(9) }), ["merged", "pr"]],
    ["2: not for a PR that the event knows as merged", see("running", { pr: "merged", seen: merged(9) }), ["running", "event"]],
    ["2: a PR that is still open", see("waiting", { pr: "open", seen: { ...merged(null), state: "open" } }), ["waiting", "event"]],
    ["3: a question, also an old one", see("running", { thread: asks }), ["waiting", "thread"]],
    ["4: a later run", see("blocked", { thread: works }), ["running", "thread"]],
    ["4: a later run of a failed node", see("failed", { thread: works }), ["running", "thread"]],
    ["4: a later run of a subagent", see("waiting", { thread: { ...ended(9), subagentSince: iso(12) } }), ["running", "thread"]],
    ["4: a subagent of an earlier run", see("waiting", { thread: { runningSince: iso(5), subagentSince: iso(12) } }), ["running", "thread"]],
    ["4: not for the run in which the agent said so", see("blocked", { thread: { runningSince: iso(9) } }), ["blocked", "event"]],
    ["5: a later failure", see("running", { thread: failed(12) }), ["blocked", "thread"]],
    ["5: a later limit", see("waiting", { thread: failed(12, "usage_limit") }), ["blocked", "thread"]],
    ["5: not a failure before the event", see("waiting", { thread: failed(9) }), ["waiting", "event"]],
    ["6: idle for five minutes", see("running", { thread: ended(25) }), ["waiting", "thread"]],
    ["6: idle for less", see("running", { thread: ended(25.1) }), ["running", "event"]],
    ["6: an old failure is no work either", see("running", { thread: failed(9) }), ["waiting", "thread"]],
    ["6: only when the event says running", see("blocked", { thread: ended(12) }), ["blocked", "event"]],
    ["6: not for the run in which the agent said so", see("running", { thread: { runningSince: iso(5) } }), ["running", "event"]],
    ["7: the issue is done", see("pending", { issue: closed }), ["passed", "issue"]],
    ["7: the issue is not planned", see("pending", { issue: { ...closed, isCompleted: false } }), ["pending", "event"]],
    ["7: only for a pending node", see("waiting", { issue: closed }), ["waiting", "event"]],
    ["8: the event", see("waiting"), ["waiting", "event"]],
    ["8: an idle thread", see("pending", { thread: {} }), ["pending", "event"]],
  ])("%s", (_rule, found, expected) => {
    expect(found).toEqual(expected);
  });
});

describe("the state of a thread", () => {
  const shown = (extra: Partial<T3Thread>) => toThread(t3Thread(extra), "t3-thread://v2/here/thread-43", "record").shown;

  test("says since when", () => {
    expect(shown({})).toMatchObject({ host: "t3code", state: "idle", since: iso(0), linked_by: "record" });
    expect(shown({ ...ended(3), updatedAt: iso(9) })).toMatchObject({ state: "idle", since: iso(3), updated_at: iso(9) });
    expect(shown({ runningSince: iso(4), subagentSince: iso(6) })).toMatchObject({ state: "running", since: iso(4) });
    expect(shown({ ...ended(3), subagentSince: iso(6) })).toMatchObject({ state: "running", since: iso(6) });
    expect(shown(failed(7))).toMatchObject({ state: "failed", since: iso(7), reset_at: null });
  });

  test("has the end of a limit only when it is known", () => {
    expect(shown(failed(7, "usage_limit", iso(60)))).toMatchObject({ state: "limited", reset_at: iso(60) });
    expect(shown(failed(7, "usage_limit", "soon"))).toMatchObject({ state: "limited", reset_at: null });
    expect(shown(failed(7, "provider_error", iso(60)))).toMatchObject({ state: "failed", reset_at: null });
  });

  test("shows a question without secrets, and a permission as one", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    const options = [{ label: "Yes", description: "Do it" }, "broken"];
    const questions = [{ header: "Go", question: `Use ${secret}?`, options, multiSelect: true }, null];
    const question = shown({ question: { id: "q", askedAt: iso(5), questions } }).question;
    expect(question).toMatchObject({ id: "q", asked_at: iso(5) });
    expect(question?.questions).toHaveLength(1);
    expect(question?.questions[0]).toMatchObject({ header: "Go", options: [{ label: "Yes", description: "Do it" }], multi: true });
    expect(JSON.stringify(question)).not.toContain(secret);
    const permission = shown({ question: { id: "q", askedAt: iso(5), questions: [] } }).question;
    expect(permission?.questions).toMatchObject([{ header: "Permission", options: [] }]);
  });
});
