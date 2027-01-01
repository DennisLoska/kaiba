import { describe, expect, test } from "bun:test";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { T3Pr, T3Thread } from "../../../server/sessions/t3-reader.ts";
import { childrenIn, findCoordinator, type GitFacts, indexThreads, linkThreads, readGitFacts, threadIdOf } from "../../../server/truth/links.ts";
import { makeTempDir } from "../sessions/helpers.ts";
import { type Draft, history, patch43, PR, stateOf } from "../waits/helpers.ts";
import { t3Thread } from "./helpers.ts";

const url = (id: string) => `t3-thread://v2/here/${encodeURIComponent(id)}`;
const NO_GIT: GitFacts = { records: new Map(), checkouts: [] };
const pr: T3Pr = { repo: "example/app", number: 51, url: PR.url, state: "open", checks: null, mergedAt: null, syncedAt: null };

async function link(
  threads: readonly Partial<T3Thread>[],
  { drafts = [], handoffs = [], git = NO_GIT }: {
    drafts?: Draft[];
    handoffs?: { issue: string; thread_url: string | null }[];
    git?: GitFacts;
  } = {},
) {
  const all = threads.map((thread) => t3Thread(thread));
  const byId = new Map(all.map((thread) => [thread.id, thread]));
  const links = linkThreads(stateOf(history(...drafts)), handoffs, git, await indexThreads({ threads: all, byId }));
  const found = links.get("issue:43");
  return { found: found && [found.threadId, found.by], links, byId };
}

describe("the thread of a node", () => {
  const event = { patch: patch43({ thread: { url: url("mcp:a"), status: "launched" } }) };
  const handoff = { issue: "43", thread_url: url("b") };
  const git: GitFacts = { records: new Map([["43", new Set(["c"])]]), checkouts: ["/work/app", "/trees/43"] };
  const withPr = { patch: patch43({ pr: PR }) };
  const branch = { worktree: "/trees/43", branch: "feat/43-store" };
  const all = [{ id: "mcp:a" }, { id: "b" }, { id: "c" }, { id: "d", prs: [pr] }, { id: "e", ...branch }];
  const sources = { drafts: [event, withPr], handoffs: [handoff], git };

  test("comes from the surest source that knows one", async () => {
    expect((await link(all, sources)).found).toEqual(["mcp:a", "event"]);
    expect((await link(all.slice(1), sources)).found).toEqual(["b", "handoff"]);
    expect((await link(all.slice(2), sources)).found).toEqual(["c", "record"]);
    expect((await link(all.slice(3), sources)).found).toEqual(["d", "pr"]);
    expect((await link(all.slice(4), sources)).found).toEqual(["e", "branch"]);
    expect((await link([], sources)).found).toBeUndefined();
  });

  test("is unknown when a source names two", async () => {
    expect((await link([{ id: "b" }, { id: "x" }], { handoffs: [handoff, { issue: "43", thread_url: url("x") }] })).found).toBeUndefined();
    const records = new Map([["43", new Set(["c", "x"])]]);
    expect((await link([{ id: "c" }, { id: "x" }], { git: { ...git, records } })).found).toBeUndefined();
    expect((await link([{ id: "c" }], { git: { ...git, records } })).found).toEqual(["c", "record"]);
    // The branch of one of them does not decide between the two.
    expect((await link([{ id: "d", prs: [pr], ...branch }, { id: "x", prs: [pr] }], sources)).found).toBeUndefined();
    expect((await link([{ id: "e", ...branch }, { id: "x", ...branch }], { git })).found).toBeUndefined();
    // The same one twice is one.
    expect((await link([{ id: "b" }], { handoffs: [handoff, handoff] })).found).toEqual(["b", "handoff"]);
  });

  test("is never a subagent, except by its ID", async () => {
    expect((await link([{ id: "d", prs: [pr], isSubagent: true }], { drafts: [withPr] })).found).toBeUndefined();
    expect((await link([{ id: "b", isSubagent: true }], { handoffs: [handoff] })).found).toEqual(["b", "handoff"]);
  });

  test.each<[string, Partial<T3Thread>]>([
    ["another issue", { ...branch, branch: "feat/430-store" }],
    ["an issue that only ends like it", { ...branch, branch: "feat/143-store" }],
    ["a number without a name", { ...branch, branch: "feat/43" }],
    ["a folder of another repo", { ...branch, worktree: "/other/43" }],
    ["no worktree", { ...branch, worktree: null }],
  ])("does not come from the branch of %s", async (_what, thread) => {
    expect((await link([{ id: "e", ...thread }], { git })).found).toBeUndefined();
  });

  test("does not come from a branch for a node of another repo", async () => {
    expect((await link([{ id: "e", ...branch }], { git, drafts: [{ patch: patch43({ repo: "example/site" }) }] })).found).toBeUndefined();
  });

  test("needs the pull request of the same repo", async () => {
    expect((await link([{ id: "d", prs: [{ ...pr, repo: "example/site" }] }], { drafts: [withPr] })).found).toBeUndefined();
  });
});

test("the coordinator started most of the linked threads", async () => {
  const records = new Map([["43", new Set(["a"])], ["44", new Set(["b"])]]);
  const coordinatorOf = async (first: string | null, second: string | null, ...more: Partial<T3Thread>[]) => {
    const { links, byId } = await link([{ id: "a", launchedFrom: first }, { id: "b", launchedFrom: second }, ...more], {
      git: { records, checkouts: [] },
    });
    return findCoordinator(links, byId)?.threadId ?? null;
  };
  expect(await coordinatorOf("boss", "boss", { id: "boss" })).toBe("boss");
  expect(await coordinatorOf("boss", null, { id: "boss" })).toBe("boss");
  expect(await coordinatorOf("boss", "other", { id: "boss" }, { id: "other" })).toBeNull();
  // Without its thread, nothing is known about it.
  expect(await coordinatorOf("boss", "boss")).toBeNull();
});

test("the ID in the URL of a thread", () => {
  expect(threadIdOf(url("mcp:launch:0a"))).toBe("mcp:launch:0a");
  expect(threadIdOf("t3-thread://v2/here/%E0%A4%A")).toBe("%E0%A4%A");
  for (const other of ["https://example.com/here/a", "t3-thread://v2/a", "a", ""]) expect(threadIdOf(other)).toBeNull();
});

describe("the record of the coordinator", () => {
  const epic = { repo: "example/app", issue: 42 };
  const line = "epic_child: 43 ticket=#43 thread=mcp:launch:0a sizing=oneshot status=running pr=none";

  test.each(["#42", "42", "example/app#42", "Example/App#42", "https://github.com/example/app/issues/42"])("of %s", (ticket) => {
    expect(childrenIn(`run_id: a\nepic_ticket: ${ticket}\n${line}\n`, epic)).toEqual([["43", "mcp:launch:0a"]]);
  });

  test.each(["#43", "#420", "example/site#42", "https://github.com/example/site/issues/42", "none"])("not of %s", (ticket) => {
    expect(childrenIn(`epic_ticket: ${ticket}\n${line}`, epic)).toEqual([]);
  });

  test("leaves out what is no child with a thread", () => {
    const record = [
      "epic_ticket: #42",
      "epic_child: 44 ticket=#44 thread=none status=pending",
      "epic_child: 45 ticket=#45 status=pending",
      `note: ${line}`,
      `epic_child: ABC-7 thread=${url("mcp:b")}`,
    ].join("\n");
    expect(childrenIn(record, epic)).toEqual([["abc-7", "mcp:b"]]);
    expect(childrenIn(line, epic)).toEqual([]);
  });

  test("is found in the Git directory, also in that of a worktree", async () => {
    const root = await makeTempDir();
    const info = join(root, "app/.git/info");
    const tree = join(root, "app/.git/worktrees/app-43");
    await mkdir(join(info, "epics/example-app-42"), { recursive: true });
    await mkdir(join(tree, "info"), { recursive: true });
    await writeFile(join(tree, "gitdir"), `${root}/trees/43/.git\n`);
    await writeFile(join(info, "oneshot-state-other.md"), `epic_ticket: #42\n${line}\n`);
    await writeFile(join(info, "oneshot-state.md"), `epic_ticket: #77\n${line.replace("0a", "0b")}\n`);
    await writeFile(join(info, "notes.md"), `epic_ticket: #42\n${line.replace("0a", "0c")}\n`);
    await writeFile(join(tree, "info/oneshot-state.md"), `epic_ticket: #42\n${line.replace("child: 43", "child: 44")}\n`);
    const facts = await readGitFacts(join(info, "epics/example-app-42"), stateOf(history()));
    expect([...facts.records].map(([key, ids]) => [key, ...ids]).sort()).toEqual([
      ["43", "mcp:launch:0a"],
      ["44", "mcp:launch:0a"],
    ]);
    expect(facts.checkouts).toEqual([join(root, "app"), join(root, "trees/43")]);
    // An epic that is stored elsewhere has no Git directory.
    expect(await readGitFacts(dirname(root), stateOf(history()))).toEqual({ records: new Map(), checkouts: [] });
  });
});
