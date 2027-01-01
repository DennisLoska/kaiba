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
function see(status: NodeStatus, extra: { thread?: Partial<T3Thread>; by?: Actor; started?: number; pr?: "open" | "merged"; /** Of the pull requests after that one. */ more?: (SeenPr | null)[] } & Partial<Pick<NodeFacts, "issue">> & { seen?: SeenPr } = {}) {
  const { thread, by = "child:43", started, pr, seen, more = [], issue = null } = extra;
  const node = { type: "issue", label: "Store", status, ...(pr && { pr: { ...PR, state: pr } }) } as EpicNode;
  const mark = { seq: 2, ts: iso(10) };
  const logged: LoggedStatus = { status, first: mark, last: { ...mark, by, summary: "" }, startedAt: started === undefined ? null : iso(started) };
  const shown = thread ? toThread(t3Thread(thread), "t3-thread://v2/here/thread-43", "event") : null;
  const { status: shownStatus, reason } = statusOf({ node, logged, thread: shown, prs: [...(pr ? [seen ?? null] : []), ...more], issue, now: at(30) });
  return [shownStatus, reason] as const;
}

describe("the first rule that fits", () => {
  const asks = { question: { id: "q", askedAt: iso(5), questions: [] }, runningSince: iso(4) };
  const open: SeenPr = { ...merged(null), state: "open" };
  const dropped: SeenPr = { ...merged(null), state: "closed" };
  const works = { runningSince: iso(11) };
  const closed = { isClosed: true, isCompleted: true, closedAt: iso(20) };

  test.each<[string, ReturnType<typeof see>, ReturnType<typeof see>]>([
    ["1: merged stays", see("merged", { thread: works }), ["merged", "event"]],
    ["1: passed stays", see("passed", { thread: asks }), ["passed", "event"]],
    ["1: skipped stays", see("skipped", { thread: failed(20) }), ["skipped", "event"]],
    ["2: the open PR is merged", see("waiting", { pr: "open", seen: merged(12) }), ["merged", "pr"]],
    ["2: also before the last event", see("waiting", { pr: "open", seen: merged(9) }), ["merged", "pr"]],
    ["2: not while its agent asks", see("running", { pr: "open", seen: merged(12), thread: asks }), ["waiting", "thread"]],
    ["2: not while the run that opened it goes on", see("running", { pr: "open", seen: merged(12), thread: { runningSince: iso(5) } }), ["running", "event"]],
    ["2: nor while a subagent of it works", see("running", { pr: "open", seen: merged(12), thread: { ...ended(9), subagentSince: iso(8) } }), ["running", "event"]],
    ["2: as soon as its agent has stopped", see("running", { pr: "open", seen: merged(12), thread: ended(29) }), ["merged", "pr"]],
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
    ["7: also for a node that the log has at work", see("waiting", { issue: closed }), ["passed", "issue"]],
    ["7: also when its thread has been idle", see("running", { issue: closed, thread: ended(22) }), ["passed", "issue"]],
    ["7: not while its agent works", see("running", { issue: closed, thread: works }), ["running", "thread"]],
    ["7: not while its agent works on a pending one", see("pending", { issue: closed, thread: works }), ["running", "thread"]],
    ["7: not right after its agent has stopped", see("running", { issue: closed, thread: ended(26) }), ["running", "event"]],
    ["7: not while it asks", see("running", { issue: closed, thread: asks }), ["waiting", "thread"]],
    ["7: not when the log goes on after that", see("waiting", { issue: { ...closed, closedAt: iso(9) } }), ["waiting", "event"]],
    ["7: not when the coordinator started it again", see("running", { issue: closed, started: 20 }), ["running", "event"]],
    ["7: not with an open PR", see("waiting", { issue: closed, more: [open] }), ["waiting", "event"]],
    ["9: the log knows the merge, and the agent has stopped", see("running", { pr: "merged", seen: merged(12), thread: ended(20) }), ["merged", "pr"]],
    ["9: also when the agent said something after it", see("waiting", { pr: "merged", seen: merged(9), thread: ended(20) }), ["merged", "pr"]],
    ["9: also without a thread, when the log is silent since then", see("running", { pr: "merged", seen: merged(12) }), ["merged", "pr"]],
    ["9: not while the agent works", see("running", { pr: "merged", seen: merged(9), thread: works }), ["running", "thread"]],
    ["9: not when the coordinator set it back", see("running", { pr: "merged", seen: merged(9), started: 10, thread: ended(20) }), ["waiting", "thread"]],
    ["9: not while its issue is open", see("waiting", { pr: "merged", seen: merged(12), thread: ended(20), issue: { isClosed: false, isCompleted: false, closedAt: null } }), ["waiting", "event"]],
    ["10: a second PR is open", see("waiting", { pr: "merged", seen: merged(12), thread: ended(20), more: [open] }), ["waiting", "event"]],
    ["10: also when the log has the first as open", see("waiting", { pr: "open", seen: merged(12), more: [open] }), ["waiting", "event"]],
    ["10: nobody has seen the second PR yet", see("waiting", { pr: "merged", seen: merged(12), thread: ended(20), more: [null] }), ["waiting", "event"]],
    ["10: both are merged", see("waiting", { pr: "merged", seen: merged(9), thread: ended(20), started: 10, more: [merged(18)] }), ["merged", "pr"]],
    ["10: the second PR was closed without a merge", see("waiting", { pr: "open", seen: merged(8), more: [dropped], issue: { isClosed: false, isCompleted: false, closedAt: null } }), ["waiting", "event"]],
    ["10: also without an issue", see("waiting", { pr: "open", seen: merged(8), more: [dropped], thread: ended(20) }), ["waiting", "event"]],
    ["10: unless its issue is done", see("waiting", { pr: "open", seen: merged(8), more: [dropped], issue: closed }), ["passed", "issue"]],
    ["10: a third PR is merged", see("waiting", { pr: "open", seen: merged(8), more: [dropped, merged(18)] }), ["merged", "pr"]],
    ["11: a new run after the merge", see("waiting", { pr: "open", seen: merged(12), thread: { runningSince: iso(14) } }), ["running", "thread"]],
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
