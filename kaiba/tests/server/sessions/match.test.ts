import { describe, expect, test } from "bun:test";
import { matchSessions, matchType } from "../../../server/sessions/match.ts";
import { makeTempDir, nodeQuery, sessionRecord, uuid } from "./helpers.ts";

const thread = "thread-0123456789abcdef";
const gone = "/no/such/folder";
const match = (session: Parameters<typeof sessionRecord>[0], node: Parameters<typeof nodeQuery>[0] = {}) =>
  matchType("codex", sessionRecord(session), nodeQuery(node));

describe("matchType", () => {
  test("prefers thread, then worktree, then branch, then mention", () => {
    const everything = {
      nativeId: thread,
      cwd: "/trees/a/src",
      branch: "feat/store",
      prompt: "Do issue #43 of epic #42",
    };
    const node = {
      threadIds: new Set([thread]),
      worktrees: ["/trees/a"],
      checkouts: ["/trees/a"],
      branches: new Set(["feat/store"]),
    };
    expect(match(everything, node)).toBe("thread");
    expect(match(everything, { ...node, threadIds: new Set() })).toBe("worktree");
    expect(match(everything, { ...node, threadIds: new Set(), worktrees: [] })).toBe("branch");
    expect(match(everything)).toBe("mention");
    expect(match({ prompt: "Something else" }, node)).toBeNull();
  });

  test("a mention can need a recent change, and nothing else does", () => {
    const node = { threadIds: new Set([thread]), mentionsSinceMs: 1_000 };
    const prompt = `Do issue #43 of epic #42 for ${thread}`;
    expect(match({ prompt, updatedMs: 999 }, node)).toBeNull();
    expect(match({ prompt, updatedMs: 1_000 }, node)).toBe("mention");
    expect(match({ nativeId: thread, updatedMs: 1 }, node)).toBe("thread");
  });

  test("matches a thread by its own ID or through a link of the same provider", () => {
    expect(match({ nativeId: uuid(7) }, { threadIds: new Set([uuid(7)]) })).toBe("thread");
    const threadSessions = new Set([`codex:${uuid(7)}`]);
    expect(match({ nativeId: uuid(7) }, { threadSessions })).toBe("thread");
    expect(matchType("opencode", sessionRecord({ nativeId: uuid(7) }), nodeQuery({ threadSessions }))).toBeNull();
    // A short thread ID is in too many prompts.
    expect(match({ prompt: "about 43" }, { threadIds: new Set(["43"]) })).toBeNull();
  });

  test("a prompt that only quotes the thread is a mention", () => {
    const node = { threadIds: new Set([thread]), worktrees: ["/trees/a"] };
    const prompt = `[The agent in T3 thread "${thread}" sent this message.] Review this`;
    expect(match({ prompt }, node)).toBe("mention");
    expect(match({ prompt, cwd: "/trees/a" }, node)).toBe("worktree");
  });

  test("a worktree covers its subfolders, but no folder that starts with the same name", () => {
    expect(match({ cwd: "/trees/a" }, { worktrees: ["/trees/a"] })).toBe("worktree");
    expect(match({ cwd: "/trees/ab" }, { worktrees: ["/trees/a"] })).toBeNull();
  });

  test("a branch of another repo with the same name does not match", async () => {
    const other = await makeTempDir();
    const node = { branches: new Set(["feat/store"]), checkouts: ["/repo"] };
    expect(match({ branch: "feat/store", cwd: other }, node)).toBeNull();
    expect(match({ branch: "feat/store", cwd: "/repo" }, node)).toBe("branch");
    expect(match({ branch: "feat/store", cwd: gone }, node)).toBe("branch");
  });

  test("a mention needs the epic and the issue, and only the first issue counts", () => {
    expect(match({ prompt: "Implement GitHub Issue #43 (Part of Epic #42)" })).toBe("mention");
    expect(match({ prompt: "Epic ID: `example-app-42`. Issue key: `43`" })).toBe("mention");
    expect(
      match({ prompt: "https://github.com/example/app/issues/43 of example/app/issues/42" }),
    ).toBe("mention");
    expect(match({ prompt: "Fix #43" })).toBeNull();
    expect(match({ prompt: "Epic #42 is large" })).toBeNull();
    expect(match({ prompt: "Epic #42: issue #430" })).toBeNull();
    // A coordinator and the assignment of a sibling name this issue, too.
    expect(match({ prompt: "Epic #42: do #44, but leave #43 alone" })).toBeNull();
    expect(match({ prompt: "Epic #42, issue #43" }, { issue: null })).toBeNull();
    const keys = { issue: "abc-1.2", issues: ["abc-1.2"] };
    expect(match({ prompt: "Epic #42: ABC-1.2 is next" }, keys)).toBe("mention");
    expect(match({ prompt: "Epic #42: abc-1x2" }, keys)).toBeNull();
  });

  test("matchSessions keeps only the matches", () => {
    const sessions = [sessionRecord({ cwd: "/a" }), sessionRecord({ cwd: "/b" })];
    const matched = matchSessions("codex", sessions, nodeQuery({ worktrees: ["/a"] }));
    expect(matched).toEqual([{ ...sessionRecord({ cwd: "/a" }), matchType: "worktree" }]);
  });
});
