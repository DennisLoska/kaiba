import { expect, test } from "bun:test";
import {
  activityOf,
  canHaveAgent,
  defaultSession,
  MAX_LOG_ENTRIES,
  mergeEntries,
  otherInUse,
  withoutImages,
} from "../../../src/client/inspector/session-model.ts";
import type { EpicNode } from "../../../src/shared/contracts.ts";
import {
  type AgentSession,
  MAX_TAIL_ENTRIES,
  type SessionEntry,
} from "../../../src/shared/sessions.ts";

const at = (minute: number) => `2027-01-01T10:${String(minute).padStart(2, "0")}:00.000Z`;

function session(id: string, extra: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    provider: "claudeAgent",
    title: null,
    role: null,
    matchType: "thread",
    branch: null,
    updatedAt: at(0),
    sendMode: "when-idle",
    sendReason: null,
    held: false,
    ...extra,
  };
}

const e = (id: string, text = ""): SessionEntry => ({
  id,
  role: "assistant",
  text,
  truncated: false,
  ts: null,
});

test.each([
  [
    "a held worktree session wins over a free thread one",
    [session("thread"), session("worktree", { matchType: "worktree", held: true })],
    "worktree",
  ],
  [
    "a held thread session wins over a newer held worktree reviewer",
    [
      session("worktree", { matchType: "worktree", held: true, updatedAt: at(5) }),
      session("thread", { matchType: "thread", held: true, updatedAt: at(1) }),
    ],
    "thread",
  ],
  [
    "T3 Code (live, thread) wins over a held native thread session",
    [
      session("native", { matchType: "thread", held: true, updatedAt: at(5) }),
      session("t3", {
        provider: "t3code",
        matchType: "thread",
        sendMode: "live",
        held: null,
        updatedAt: at(1),
      }),
    ],
    "t3",
  ],
  [
    "of two equal ones, the newest wins",
    [session("old", { updatedAt: at(1) }), session("new", { updatedAt: at(9) })],
    "new",
  ],
  [
    "a free branch session wins over a held mention",
    [
      session("mention", { matchType: "mention", held: true }),
      session("branch", { matchType: "branch", held: false }),
    ],
    "branch",
  ],
  [
    "with only mentions, the held one wins",
    [
      session("free", { matchType: "mention", held: false, updatedAt: at(9) }),
      session("held", { matchType: "mention", held: true, updatedAt: at(1) }),
    ],
    "held",
  ],
])("defaultSession: %s", (_name, sessions, expected) => {
  expect(defaultSession(sessions)?.id).toBe(expected);
});

test("defaultSession of an empty list is undefined", () => {
  expect(defaultSession([])).toBeUndefined();
});

test.each([
  ["a held one, when the chosen one is free", {}, { held: true }, "other"],
  ["none, when the other one is free, too", {}, { held: false }, undefined],
  ["none, when nobody can tell whether the other one is held", {}, { held: null }, undefined],
  ["none, when the other one only mentions the node", {}, { held: true, matchType: "mention" }, undefined],
  ["none, when the chosen one is held", { held: true }, { held: true }, undefined],
  ["none, when nobody can tell whether the chosen one is held", { held: null }, { held: true }, undefined],
  ["none, when the chosen one is live", { sendMode: "live" }, { held: true }, undefined],
] satisfies [string, Partial<AgentSession>, Partial<AgentSession>, string | undefined][])(
  "otherInUse offers %s",
  (_name, chosen, other, expected) => {
    const mine = session("chosen", chosen);
    expect(otherInUse([mine, session("other", other)], mine)?.id).toBe(expected);
  },
);

test("otherInUse never offers the chosen session, also when the list knows better than the page", () => {
  expect(otherInUse([session("chosen", { held: true })], session("chosen"))).toBeUndefined();
});

test("otherInUse offers the best fit of several held ones", () => {
  const chosen = session("chosen");
  const branch = session("branch", { matchType: "branch", held: true, updatedAt: at(9) });
  const worktree = session("worktree", { matchType: "worktree", held: true, updatedAt: at(1) });
  expect(otherInUse([chosen, branch, worktree], chosen)?.id).toBe("worktree");
});

test("a known ID is replaced in place, and new ones are appended", () => {
  const merged = mergeEntries(
    [e("a", "1"), e("b", "2"), e("c", "3")],
    { reset: false, entries: [e("b", "B"), e("d", "4")] },
  );
  expect(merged).toEqual([e("a", "1"), e("b", "B"), e("c", "3"), e("d", "4")]);
});

test("reset drops the earlier entries", () => {
  expect(mergeEntries([e("a"), e("b")], { reset: true, entries: [e("c")] })).toEqual([e("c")]);
});

test("a cap of 3 keeps the last three", () => {
  const merged = mergeEntries(
    [e("a"), e("b"), e("c")],
    { reset: false, entries: [e("d")] },
    3,
  );
  expect(merged).toEqual([e("b"), e("c"), e("d")]);
});

test("without a cap, the log keeps the last MAX_LOG_ENTRIES", () => {
  const all = Array.from({ length: MAX_LOG_ENTRIES + 2 }, (_, index) => e(`e${index}`));
  const merged = mergeEntries(all.slice(0, 5), { reset: false, entries: all.slice(5) });
  expect(merged).toEqual(all.slice(2));
});

test("mergeEntries leaves its inputs unchanged", () => {
  const before = [e("a", "1"), e("b", "2")];
  const update = { reset: false, entries: [e("b", "B"), e("c", "3")] };
  const snapshot = structuredClone({ before, update });

  mergeEntries(before, update, 2);
  expect({ before, update }).toEqual(snapshot);
});

test("the log keeps at least as many entries as the tail of a new stream", () => {
  expect(MAX_LOG_ENTRIES).toBeGreaterThanOrEqual(MAX_TAIL_ENTRIES);
});

test.each([
  ["![a](https://x.test/a.png)", "[Image: a](https://x.test/a.png)"],
  ["![](https://x.test/a.png)", "[Image](https://x.test/a.png)"],
  ["![a [b] c](https://x.test/a)", "[Image: a [b] c](https://x.test/a)"],
  ["!![a](https://x.test/a)", "!\u2060[Image: a](https://x.test/a)"],
  ['![a](https://x.test/a "t")', '!\u2060[a](https://x.test/a "t")'],
  ["![a](/api/x)", "[Image: a](/api/x)"],
  ["vec![1, 2]", "vec![1, 2]"],
  ["```\n![a](https://x.test/a)\n```", "```\n![a](https://x.test/a)\n```"],
  ["~~~~\n![a](https://x.test/a)\n~~~~", "~~~~\n![a](https://x.test/a)\n~~~~"],
  ["```\n![a](https://x.test/a)", "```\n![a](https://x.test/a)"],
  ["~~~~\n![a](https://x.test/a)", "~~~~\n![a](https://x.test/a)"],
  ["```\ncode\n```\n![a](https://x.test/a)", "```\ncode\n```\n[Image: a](https://x.test/a)"],
  ["![a](https://x.test/a)\r\ntext", "[Image: a](https://x.test/a)\ntext"],
])("withoutImages: %j", (input, expected) => {
  expect(withoutImages(input)).toBe(expected);
});

test("withoutImages: no image survives outside of fences, for any mix of up to six parts", () => {
  const parts = ["!", "[", "]", "(", ")", "a", "\\", "https://x.test"];
  const survivesIn = (out: string) => {
    const firstImage = out.indexOf("![");
    const lastLink = out.lastIndexOf("](");
    return firstImage !== -1 && lastLink !== -1 && firstImage < lastLink;
  };
  const failures: string[] = [];
  const visit = (text: string, depth: number): void => {
    if (survivesIn(withoutImages(text))) failures.push(text);
    if (depth === 0) return;
    for (const part of parts) visit(text + part, depth - 1);
  };
  visit("", 6);
  expect(failures.slice(0, 5)).toEqual([]);
});

test.each([
  ["an issue", "issue", undefined],
  ["a scout", "scout", undefined],
  ["an architect", "architect", undefined],
] as const)("canHaveAgent: %s can have an agent", (_name, type, thread) => {
  expect(canHaveAgent(node(type, thread))).toBe(true);
});

test("canHaveAgent: a release without a thread cannot, with one it can", () => {
  expect(canHaveAgent(node("release"))).toBe(false);
  expect(canHaveAgent(node("release", { url: "t3-thread://v2/example/1", status: "running" }))).toBe(
    true,
  );
});

test("canHaveAgent: undefined cannot", () => {
  expect(canHaveAgent(undefined)).toBe(false);
});

function node(
  type: EpicNode["type"],
  thread?: { url: string; status: string },
): EpicNode {
  return {
    type,
    label: "Node",
    status: "pending",
    ...(thread === undefined ? {} : { thread }),
  };
}

test("a session that Kaiba sends to is at work, although it is also held", () => {
  expect(activityOf(true, true)).toBe("sending");
  expect(activityOf(true, false)).toBe("held");
  expect(activityOf(false, false)).toBe("free");
  expect(activityOf(null, false)).toBe("unknown");
});
