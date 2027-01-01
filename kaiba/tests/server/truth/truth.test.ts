import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../../../server/config.ts";
import { KaibaDb } from "../../../server/db.ts";
import { T3Reader } from "../../../server/sessions/t3-reader.ts";
import { createTruth, type Truth } from "../../../server/truth/index.ts";
import { createWaitTracker } from "../../../server/waits/tracker.ts";
import type { EpicState } from "../../../src/shared/contracts.ts";
import { lockDatabase, makeTempDir } from "../sessions/helpers.ts";
import { T3Database } from "../sessions/t3-database.ts";
import { at, type Draft, EPIC, history, iso, patch43, PR, stateOf } from "../waits/helpers.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const url = (id: string) => `t3-thread://v2/here/${id}`;
const linked = { min: 0, patch: patch43({ thread: { url: url("a"), status: "running" } }) };
const issues = (...numbers: number[]) =>
  Object.fromEntries(numbers.map((number) => [`issue:${number}`, { type: "issue", label: `No. ${number}`, status: "pending" }]));

interface Options {
  drafts?: Draft[];
  t3?: boolean;
  gh?: boolean;
  /** What GitHub knows, by `p51` or `i43`. */
  repository?: Record<string, unknown>;
}

/** A Kaiba with one epic, a T3 Code and a GitHub. `issue:43` and `issue:44` run since minute 0. */
async function setup({ drafts = [], t3 = true, gh = false, repository = {} }: Options = {}) {
  const root = await makeTempDir();
  const userdata = join(root, "t3");
  const t3Db = new T3Database(userdata);
  const source = join(root, "app/.git/info/epics", EPIC);
  await mkdir(source, { recursive: true });
  const clock = { min: 1 };
  const github = { repository, calls: 0, isBroken: false, asked: "" };
  const now = () => at(clock.min);
  const config = loadConfig({
    HOME: root,
    T3_USERDATA_DIR: userdata,
    KAIBA_T3_SESSIONS: t3 ? "1" : "0",
    KAIBA_GITHUB: gh ? "1" : "0",
  });
  const db = new KaibaDb(join(root, "kaiba.sqlite"));
  cleanups.push(() => db.close(), () => t3Db.close());

  const events = [...drafts];
  const ingest = (change: (state: EpicState) => void = () => {}) => {
    const all = history(...events);
    const state = stateOf(all);
    change(state);
    db.reingestEpic({ epicId: EPIC, sourceDir: source, state, events: all, hazards: [], handoffs: [], summary: null, cursors: [] });
  };
  ingest();
  const add = (...more: Draft[]) => {
    events.push(...more);
    ingest();
  };
  const state = () => {
    const stored = db.getEpicMeta(EPIC)?.state;
    if (!stored) throw new Error("No epic");
    return stored;
  };

  /** The truth and the waits of one server. */
  const start = () => {
    const published: string[] = [];
    const truth: Truth = createTruth({
      config,
      db,
      waits: (stored) => waits.view(stored).waits,
      publish: (id) => published.push(id),
      now,
      ...(t3 ? { reader: new T3Reader(userdata, { ttlMs: 0, now }) } : {}),
      runGh: async (args) => {
        github.calls += 1;
        github.asked = args.at(-1) ?? "";
        if (github.isBroken) throw new Error("No network");
        return JSON.stringify({ data: { repository: github.repository } });
      },
    });
    const waits = createWaitTracker({
      db,
      sessions: {
        activity: async () => ({ sessions: [], failed: [] }),
        lastEntry: async () => null,
        strongMatches: async () => ({ sessions: [], isComplete: true }),
        hasRoom: () => false,
        send: () => null,
      },
      observe: (stored) => truth.apply(stored),
      readThreads: (stored) => truth.threads(stored),
      readLeases: async () => [],
      readClaims: async () => [],
      readWaits: async () => [],
      publish: () => {},
      settings: config.waits,
      now,
    });
    cleanups.push(async () => {
      await waits.stop();
      await truth.stop();
    });
    const look = async (min = clock.min) => {
      clock.min = min;
      await truth.refresh();
      await waits.refresh();
      return view();
    };
    const view = () => {
      const shown = { ...truth.view(state()), waits: waits.view(state()).waits };
      const wait43 = shown.waits.find(({ node }) => node === "issue:43");
      const statusOf = (id: string) => [shown.truth.nodes[id]?.status, shown.truth.nodes[id]?.reason];
      const [listed] = db.listEpics((stored) => truth.view(stored));
      return { ...shown, listed, wait43, statusOf, kinds: shown.health.blockers.map(({ kind, node }) => `${kind} ${node}`) };
    };
    return { truth, waits, look, view, published };
  };
  return { ...start(), start, t3Db, clock, github, db, add, ingest, state, source, root, userdata };
}

describe("the live epic that started this", () => {
  test("a node stayed blocked while its agent worked", async () => {
    const { t3Db, look } = await setup({ drafts: [linked, { min: 10, actor: "child:43", patch: patch43({ status: "blocked" }) }] });
    t3Db.thread("a").run("a", { startedAt: iso(12) });
    const { statusOf, health, truth } = await look(30);
    expect(statusOf("issue:43")).toEqual(["running", "thread"]);
    expect(truth.nodes["issue:43"]?.thread).toMatchObject({ state: "running", since: iso(12), url: url("a"), linked_by: "event" });
    expect(health).toMatchObject({ state: "running", blockers: [] });
  });

  test("a node stayed running hours after its agent had stopped", async () => {
    const { t3Db, look } = await setup({ drafts: [linked] });
    t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(20) });
    expect((await look(24)).statusOf("issue:43")).toEqual(["running", "event"]);
    const { statusOf, wait43 } = await look(200);
    expect(statusOf("issue:43")).toEqual(["waiting", "thread"]);
    expect(wait43).toMatchObject({ on: "unknown", since: iso(20) });
  });

  test("a node waited 14 hours for issues of which two had merged", async () => {
    const said = { min: 10, actor: "child:43", summary: "PR waits for #45, #46, #47 and #48. Nothing else to do" } as const;
    const merged = (id: number, min: number): Draft => ({ min, patch: { nodes: { [`issue:${id}`]: { status: "merged" } } } });
    const { t3Db, look, add } = await setup({
      drafts: [linked, { patch: { nodes: issues(45, 46, 47, 48) } }, { ...said, patch: patch43({ status: "waiting" }) }],
    });
    t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(11) });
    const first = (await look(20)).wait43;
    expect(first).toMatchObject({ on: "child", target: "issue:45", detail: "#45", since: iso(10) });

    add(merged(45, 30), merged(46, 40));
    const { wait43, kinds } = await look(850);
    // The same wait goes on for the third.
    expect(wait43).toMatchObject({ id: first?.id, target: "issue:47", detail: "#47", since: iso(10) });
    expect(kinds).not.toContain("released issue:43");

    add(merged(48, 860), merged(47, 870));
    const after = await look(880);
    expect(after.wait43).toMatchObject({ on: "unknown", target: null });
    expect(after.health.blockers.find(({ node }) => node === "issue:43")).toMatchObject({
      kind: "released",
      since: iso(870),
      summary: "All that it waited for has ended: #45, #46, #47, #48",
    });
  });
});

test("a question counts only while its run goes on", async () => {
  const { t3Db, look } = await setup({ drafts: [linked] });
  const run = t3Db.thread("a").run("a", { startedAt: iso(1) });
  t3Db.ask("a", run, iso(5), [{ header: "Go", question: "Merge it?", options: [], multiSelect: false }]);
  const asking = await look(30);
  expect(asking.statusOf("issue:43")).toEqual(["waiting", "thread"]);
  expect(asking.wait43).toMatchObject({ on: "user", since: iso(5), offer: null });
  expect(asking.health).toMatchObject({
    state: "needs_you",
    blockers: [{ kind: "question", node: "issue:43", since: iso(5), summary: "Merge it?" }],
  });

  t3Db.endRun(run, iso(31));
  const after = await look(40);
  expect(after.truth.nodes["issue:43"]?.thread).toMatchObject({ state: "idle", question: null });
  expect(after.wait43?.on).toBe("unknown");
  expect(after.health.state).toBe("running");
});

test("a limit blocks the node until its next run", async () => {
  const { t3Db, look } = await setup({ drafts: [linked] });
  t3Db.thread("a").run("a", {
    status: "failed",
    startedAt: iso(1),
    endedAt: iso(20),
    failure: { class: "usage_limit", message: "No quota", resetAt: iso(300) },
  });
  const limited = await look(30);
  expect(limited.statusOf("issue:43")).toEqual(["blocked", "thread"]);
  expect(limited.truth.nodes["issue:43"]?.thread).toMatchObject({ state: "limited", reset_at: iso(300) });
  expect(limited.health.blockers).toMatchObject([
    { kind: "limit", node: "issue:43", since: iso(20), summary: "Its usage limit is used up until 2026-01-05 15:00 UTC" },
  ]);
  t3Db.run("a", { startedAt: iso(301) });
  expect((await look(302)).kinds).not.toContainEqual(expect.stringContaining("issue:43"));
});

test("a subagent at work counts for the node, also one below another", async () => {
  const { t3Db, look } = await setup({ drafts: [linked, { min: 10, patch: patch43({ status: "waiting" }) }] });
  t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(11) });
  t3Db.thread("sub", { subagentOf: "a" }).run("sub", { status: "completed", startedAt: iso(11), endedAt: iso(12) });
  expect((await look(20)).statusOf("issue:43")).toEqual(["waiting", "event"]);
  t3Db.thread("deep", { subagentOf: "sub" }).run("deep", { startedAt: iso(15) });
  const { statusOf, truth } = await look(20);
  expect(statusOf("issue:43")).toEqual(["running", "thread"]);
  expect(truth.nodes["issue:43"]?.thread?.since).toBe(iso(15));
});

test("an agent that works again no longer waits for what it said before", async () => {
  const said = { min: 10, actor: "child:43", summary: "Waiting for #44", patch: patch43({ status: "waiting" }) } as const;
  const { t3Db, look, add } = await setup({ drafts: [linked, said] });
  const first = t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(11) });
  expect(first).toBe("run:a:1");
  expect((await look(12)).wait43).toMatchObject({ on: "child", target: "issue:44" });
  const second = t3Db.run("a", { startedAt: iso(13) });
  expect((await look(14)).wait43).toBeUndefined();
  // What it says from then on counts.
  add({ min: 15, actor: "child:43", summary: "Waiting for CI" });
  expect((await look(16)).wait43).toMatchObject({ on: "ci", since: iso(15) });
  t3Db.endRun(second, iso(17));
  expect((await look(18)).wait43).toMatchObject({ on: "ci", since: iso(15) });
});

test("an agent that has gone on after the end of its wait is not released again", async () => {
  const { t3Db, look } = await setup({
    drafts: [
      linked,
      { min: 10, actor: "child:43", summary: "Waiting for #44", patch: patch43({ status: "waiting" }) },
      { min: 12, patch: { nodes: { "issue:44": { status: "merged" } } } },
    ],
  });
  t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(11) });
  expect((await look(13)).kinds).toEqual(["released issue:43"]);
  t3Db.run("a", { status: "completed", startedAt: iso(13), endedAt: iso(17) });
  expect((await look(18)).kinds).toEqual([]);
  // It stands still for another reason.
  expect((await look(80)).kinds).toEqual(["quiet issue:43"]);
});

describe("pull requests and issues", () => {
  const open = { min: 5, actor: "child:43", patch: patch43({ status: "waiting", pr: PR }) } as const;
  const t3Pr = (snapshot: unknown) => ({ repository: "Example/app", number: 51, url: PR.url, snapshot });
  const merged = { state: "merged", mergedAt: iso(20), syncedAt: iso(21), checksState: "passing" };

  test("T3 Code knows that one was merged", async () => {
    const { t3Db, look } = await setup({ drafts: [open] });
    t3Db.thread("a", { prs: [t3Pr({ state: "open", syncedAt: iso(6), checksState: "pending" })] });
    const before = await look(7);
    expect(before.statusOf("issue:43")).toEqual(["waiting", "event"]);
    expect(before.truth.nodes["issue:43"]).toMatchObject({
      thread: { linked_by: "pr" },
      pr: { number: 51, url: PR.url, state: "open", checks: "pending", synced_at: iso(6) },
    });
    t3Db.thread("a", { prs: [t3Pr(merged)] });
    const after = await look(22);
    expect(after.statusOf("issue:43")).toEqual(["merged", "pr"]);
    expect(after.wait43).toBeUndefined();
    expect(after.health).toMatchObject({ done: 1, total: 2 });
  });

  test("GitHub knows it, too, and which issues are done", async () => {
    const { look, github } = await setup({
      t3: false,
      gh: true,
      drafts: [open, { patch: { nodes: issues(45, 46) } }],
      repository: {
        p51: { state: "MERGED", mergedAt: iso(20), commits: { nodes: [] } },
        i45: { state: "CLOSED", stateReason: "COMPLETED", closedAt: iso(20) },
        i46: { state: "CLOSED", stateReason: "NOT_PLANNED", closedAt: iso(20) },
      },
    });
    const { statusOf, health } = await look(22);
    expect(["issue:43", "issue:45", "issue:46"].map(statusOf)).toEqual([["merged", "pr"], ["passed", "issue"], ["pending", "event"]]);
    expect(health).toMatchObject({ state: "running", done: 2, total: 4 });
    github.repository.i42 = { state: "CLOSED", stateReason: "COMPLETED", closedAt: iso(23) };
    expect((await look(24)).health).toMatchObject({ state: "done", blockers: [] });
  });

  test("a wait ends with the merge that only GitHub knows, at the time of that", async () => {
    const { t3Db, look } = await setup({
      gh: true,
      drafts: [
        { ...linked, patch: { nodes: { ...linked.patch.nodes, "issue:44": { pr: { ...PR, number: 52, url: PR.url.replace("51", "52") } } } } },
        // By the number of its pull request.
        { min: 10, actor: "child:43", summary: "Waiting for #52 to merge", patch: patch43({ status: "waiting" }) },
      ],
      repository: { p52: { state: "MERGED", mergedAt: iso(20), commits: { nodes: [] } } },
    });
    t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(11) });
    expect((await look(30)).health.blockers).toMatchObject([{ kind: "released", node: "issue:43", since: iso(20) }]);
  });
});

describe("what the list and the page of an epic say is the same", () => {
  const second = { kind: "pr.opened", actor: "child:43", node: "issue:43" } as const;
  const url52 = PR.url.replace("51", "52");

  const idle = { status: "completed", startedAt: iso(1), endedAt: iso(11) };
  const mergedAt = (min: number) => ({ state: "MERGED", mergedAt: iso(min), commits: { nodes: [] } });
  const pr52 = { ...PR, number: 52, url: url52 };

  test("a merge of GitHub that the coordinator answers with running is not the end", async () => {
    const { t3Db, look, github, add } = await setup({
      gh: true,
      drafts: [
        linked,
        { min: 5, ...second, patch: patch43({ status: "waiting", pr: PR }) },
        { min: 21, kind: "pr.merged", actor: "github", node: "issue:43", patch: patch43({ status: "running", pr: { state: "merged" } }) },
      ],
      repository: { p51: mergedAt(20), i43: { state: "CLOSED", stateReason: "COMPLETED", closedAt: iso(20) } },
    });
    t3Db.thread("a").run("a", idle);
    expect((await look(30)).statusOf("issue:43")).toEqual(["waiting", "thread"]);
    // The pull request that was still to come.
    add({ min: 35, ...second, patch: patch43({ status: "waiting", pr: pr52 }) });
    github.repository.p52 = mergedAt(40);
    expect((await look(50)).statusOf("issue:43")).toEqual(["merged", "pr"]);
  });

  test("the merge of an earlier pull request does not end a node whose latest was closed", async () => {
    const { t3Db, look } = await setup({
      gh: true,
      drafts: [
        linked,
        { min: 5, ...second, patch: patch43({ status: "waiting", pr: PR }) },
        { min: 15, ...second, patch: patch43({ status: "waiting", pr: pr52 }) },
      ],
      repository: {
        p51: mergedAt(12),
        p52: { state: "CLOSED", mergedAt: null, commits: { nodes: [] } },
        i43: { state: "OPEN", stateReason: null, closedAt: null },
      },
    });
    t3Db.thread("a").run("a", idle);
    const { statusOf, truth } = await look(30);
    expect(statusOf("issue:43")).toEqual(["waiting", "event"]);
    expect(truth.nodes["issue:43"]?.pr).toMatchObject({ number: 52, state: "closed" });
  });

  test("also where only GitHub and the threads know it", async () => {
    const { t3Db, look } = await setup({
      gh: true,
      drafts: [
        linked,
        { patch: { nodes: issues(45, 46) } },
        { min: 5, actor: "child:44", patch: { nodes: { "issue:44": { status: "waiting", pr: PR } } } },
      ],
      repository: {
        p51: { state: "MERGED", mergedAt: iso(20), commits: { nodes: [] } },
        i45: { state: "CLOSED", stateReason: "COMPLETED", closedAt: iso(20) },
      },
    });
    t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(11) });
    const { listed, truth, health } = await look(30);
    const counts: Record<string, number> = {};
    for (const { status } of Object.values(truth.nodes)) counts[status] = (counts[status] ?? 0) + 1;
    expect(listed?.nodes).toMatchObject(counts);
    expect(listed?.nodes).toMatchObject({ waiting: 1, merged: 1, passed: 1, pending: 1, running: 1 });
    expect(listed).toMatchObject({ prs: { open: 0, merged: 1, closed: 0 }, health, status: "active" });
  });

  test("a closed issue ends the epic, and an open one brings it back", async () => {
    const { look, github, waits, state } = await setup({
      t3: false,
      gh: true,
      drafts: [{ min: 1, patch: patch43({ status: "waiting" }) }],
      repository: { i42: { state: "CLOSED", stateReason: "NOT_PLANNED", closedAt: iso(23) } },
    });
    const { listed, truth, health } = await look(200);
    expect(truth.epic).toEqual({ status: "closed", closed_at: iso(23) });
    expect(listed).toMatchObject({ status: "closed", closed_at: iso(23), health: { state: "done", blockers: [] } });
    expect(health.state).toBe("done");
    // Nobody waits there any more.
    expect(waits.view(state())).toMatchObject({ waits: [], waits_ready: true });
    github.repository.i42 = { state: "OPEN", stateReason: "REOPENED", closedAt: null };
    const again = await look(202);
    expect([again.truth.epic.status, again.listed?.status, again.waits.length > 0]).toEqual(["active", "active", true]);
  });

  test("a second pull request without a change of the node keeps it open until that is merged, too", async () => {
    const done = { state: "CLOSED", stateReason: "COMPLETED", closedAt: iso(10) };
    const { t3Db, look, github } = await setup({
      gh: true,
      drafts: [
        linked,
        { min: 5, actor: "child:43", patch: patch43({ status: "waiting", pr: PR }) },
        // The coordinator knows that there is more to come.
        { min: 11, kind: "pr.merged", patch: patch43({ status: "running", pr: { state: "merged" } }) },
        { ...second, min: 15, summary: "PR #52: the rest", data: { pr: 52, url: url52 } },
      ],
      repository: {
        p51: { state: "MERGED", mergedAt: iso(10), commits: { nodes: [] } },
        p52: { state: "OPEN", mergedAt: null, commits: { nodes: [] } },
        i43: done,
      },
    });
    t3Db.thread("a").run("a", { status: "completed", startedAt: iso(12), endedAt: iso(16) });
    const open = await look(40);
    expect(open.statusOf("issue:43")).toEqual(["waiting", "thread"]);
    expect(open.truth.nodes["issue:43"]?.pr).toMatchObject({ number: 52, url: url52, state: "open" });
    expect(open.listed?.prs).toEqual({ open: 1, merged: 0, closed: 0 });
    github.repository.p52 = { state: "MERGED", mergedAt: iso(41), commits: { nodes: [] } };
    const merged = await look(42);
    expect(merged.statusOf("issue:43")).toEqual(["merged", "pr"]);
    expect(merged.listed?.prs).toEqual({ open: 0, merged: 1, closed: 0 });
  });

  test.each<[string, Draft]>([
    ["in its summary", { ...second, summary: "PR #52 opened" }],
    ["by its number", { ...second, data: { number: 52 } }],
    ["as an object, for the node of the actor", { ...second, node: undefined, data: { pr: { number: 52, url: url52 } } }],
  ])("an event names a pull request %s", async (_how, draft) => {
    const { look, github } = await setup({ t3: false, gh: true, drafts: [{ ...draft, min: 2 }] });
    github.repository.p52 = { state: "MERGED", mergedAt: iso(3), commits: { nodes: [] } };
    expect((await look(5)).statusOf("issue:43")).toEqual(["merged", "pr"]);
  });

  test("one that does not exist keeps nothing open", async () => {
    const { look } = await setup({
      t3: false,
      gh: true,
      drafts: [{ ...second, min: 2, data: { number: 999 } }],
      repository: { i43: { state: "CLOSED", stateReason: "COMPLETED", closedAt: iso(4) } },
    });
    expect((await look(5)).statusOf("issue:43")).toEqual(["passed", "issue"]);
  });
});

test("GitHub is asked about all pull requests, and about every issue of a node that is not done", async () => {
  const { look, github } = await setup({
    t3: false,
    gh: true,
    drafts: [
      { patch: { nodes: issues(45) } },
      { min: 5, patch: patch43({ status: "waiting", pr: PR }) },
      { min: 6, patch: { nodes: { "issue:44": { status: "merged", pr: { ...PR, number: 52, url: PR.url.replace("51", "52"), state: "merged" } } } } },
    ],
  });
  await look(7);
  expect([...github.asked.matchAll(/([pi]\d+):/g)].map(([, name]) => name)).toEqual(["p51", "p52", "i42", "i43", "i45"]);
});

describe("the agent that runs the epic", () => {
  const record = (orchestrator_url: string): Draft => ({ min: 2, patch: { epic: { orchestrator_url } } });

  test("is the one that the epic records, and else the one that started most agents", async () => {
    const { t3Db, look, add, truth, state } = await setup({ drafts: [linked] });
    t3Db.thread("boss", { title: "orchestrator: Offline mode" });
    t3Db.thread("next", { title: "orchestrator: a takeover", updatedAt: iso(-60 * 24 * 90) });
    t3Db.thread("a", { launchedFrom: "boss", title: "implementer: Store" }).run("a", { startedAt: iso(1) });
    const found = await look(5);
    expect(found.truth.coordinator).toMatchObject({ url: "t3-thread://v2/local/boss", role: "orchestrator" });
    expect(found.truth.nodes["issue:43"]?.thread?.role).toBe("implementer");
    expect([found.listed?.orchestrator_url, truth.orchestratorThread(state())]).toEqual(["t3-thread://v2/local/boss", "boss"]);
    add(record(url("next")));
    const recorded = await look(6);
    expect(recorded.truth.coordinator).toMatchObject({ url: url("next"), linked_by: "event", title: "orchestrator: a takeover" });
    expect([recorded.listed?.orchestrator_url, truth.orchestratorThread(state())]).toEqual([url("next"), "next"]);
  });

  test("is known without T3 Code, and only as the link of a thread", async () => {
    const { view, add } = await setup({ t3: false, drafts: [record(url("boss"))] });
    expect(view().listed?.orchestrator_url).toBe(url("boss"));
    add(record("https://example.com/"));
    expect(view().listed?.orchestrator_url).toBeNull();
  });
});

test("a forced reading asks GitHub at once, and begins after the call", async () => {
  const { truth, github, clock, t3Db, view } = await setup({ gh: true, drafts: [linked] });
  await truth.refresh();
  clock.min += 0.1;
  await truth.refresh();
  expect(github.calls).toBe(1);
  const running = truth.refresh();
  t3Db.thread("a").run("a", { startedAt: iso(1) });
  await truth.refreshNow();
  await running;
  expect(github.calls).toBe(2);
  expect(view().truth.nodes["issue:43"]?.thread?.state).toBe("running");
});

test("after a restart, GitHub has said what it said before", async () => {
  const { look, start, github } = await setup({
    t3: false,
    gh: true,
    drafts: [{ min: 5, actor: "child:43", patch: patch43({ status: "waiting", pr: PR }) }],
    repository: { p51: { state: "MERGED", mergedAt: iso(20), commits: { nodes: [] } } },
  });
  await look(22);
  github.isBroken = true;
  const next = start();
  expect(next.view().statusOf("issue:43")).toEqual(["merged", "pr"]);
  const { truth, statusOf } = await next.look(900);
  expect([truth.unread, truth.read_at, statusOf("issue:43")]).toEqual([["GitHub for example/app"], iso(22), ["merged", "pr"]]);
});

test("the time of the reading is that of the oldest source", async () => {
  const { t3Db, look, github } = await setup({ gh: true, drafts: [linked] });
  t3Db.thread("a");
  expect((await look(5)).truth.read_at).toBe(iso(5));
  github.isBroken = true;
  expect((await look(9)).truth).toMatchObject({ read_at: iso(5), unread: ["GitHub for example/app"] });
});

describe("a source that cannot be read", () => {
  const blocked = { min: 1, actor: "child:43", patch: patch43({ status: "blocked" }) } as const;

  test("keeps the state of its threads for ten minutes, and says how old all is", async () => {
    const { t3Db, look } = await setup({ drafts: [linked, blocked] });
    t3Db.thread("a").run("a", { startedAt: iso(2) });
    expect((await look(5)).truth).toMatchObject({ read_at: iso(5), unread: [] });
    const unlock = lockDatabase(t3Db.path);
    const kept = await look(15);
    expect([kept.truth.unread, kept.truth.read_at, kept.statusOf("issue:43")]).toEqual([["T3 Code"], iso(5), ["running", "thread"]]);
    const old = await look(15.1);
    expect([old.truth.unread, old.truth.read_at, old.statusOf("issue:43")]).toEqual([["T3 Code"], iso(5), ["blocked", "event"]]);
    expect(old.truth.nodes["issue:43"]?.thread).toBeNull();
    unlock();
    const again = await look(16);
    expect([again.truth.unread, again.statusOf("issue:43")]).toEqual([[], ["running", "thread"]]);
  }, 30_000);

  test.each<[string, (path: string, t3Db: T3Database) => unknown]>([
    ["of another version", (_, { db }) => db.exec("UPDATE orchestration_v2_projection_metadata SET schema_version = 3")],
    ["with other tables", (_, { db }) => db.exec("DROP TABLE orchestration_v2_projection_runs")],
    ["that is no database", (path) => writeFile(path, "not a database, but long enough to have a header that is wrong")],
  ])("breaks nothing: one %s", async (_what, damage) => {
    const { t3Db, look } = await setup({ drafts: [linked, blocked] });
    t3Db.thread("a").run("a", { startedAt: iso(2) });
    await damage(t3Db.path, t3Db);
    const { truth, statusOf } = await look(5);
    expect([truth.unread, truth.read_at, statusOf("issue:43")]).toEqual([["T3 Code"], null, ["blocked", "event"]]);
  });

  test("is named, also when it is GitHub", async () => {
    const { look, github } = await setup({ t3: false, gh: true });
    github.isBroken = true;
    expect((await look(5)).truth).toMatchObject({ unread: ["GitHub for example/app"], read_at: null });
  });
});

describe("without a source", () => {
  test("everything is as the event log says", async () => {
    const drafts: Draft[] = [linked, { min: 3, actor: "child:43", patch: patch43({ status: "waiting", pr: PR }) }];
    const { look, truth, state, github, published } = await setup({ t3: false, drafts });
    const shown = await look(200);
    expect(Object.values(shown.truth.nodes).every(({ reason, thread, pr }) => reason === "event" && !thread && !pr)).toBe(true);
    expect(Object.entries(shown.truth.nodes).map(([id, { status }]) => [id, status])).toEqual(
      Object.entries(state().nodes).map(([id, { status }]) => [id, status]),
    );
    expect(truth.apply(state())).toEqual(state());
    expect(shown.truth).toMatchObject({ coordinator: null, read_at: null, unread: [] });
    expect([github.calls, published]).toEqual([0, []]);
  });
});

test("nothing that is stored changes", async () => {
  const { t3Db, look, db, state } = await setup({ drafts: [linked] });
  t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(20) });
  const before = [JSON.stringify(state()), JSON.stringify(db.getEpicEventRows(EPIC, 1)), (await readFile(t3Db.path)).toString("hex")];
  const { statusOf } = await look(200);
  expect(statusOf("issue:43")).toEqual(["waiting", "thread"]);
  expect([JSON.stringify(state()), JSON.stringify(db.getEpicEventRows(EPIC, 1)), (await readFile(t3Db.path)).toString("hex")]).toEqual(before);
});

test("an epic that is over stays as its log says", async () => {
  const { t3Db, look, ingest } = await setup({ drafts: [linked] });
  t3Db.thread("a").run("a", { status: "completed", startedAt: iso(1), endedAt: iso(20) });
  ingest((state) => {
    state.epic.status = "closed";
  });
  const { statusOf, health } = await look(200);
  expect(statusOf("issue:43")).toEqual(["running", "event"]);
  expect(health).toMatchObject({ state: "done", blockers: [] });
});

test("an epic is published when something is new, and not for the time of a reading", async () => {
  const { t3Db, look, published } = await setup({ drafts: [linked] });
  const run = t3Db.thread("a").run("a", { startedAt: iso(1) });
  await look(2);
  await look(3);
  t3Db.thread("a", { updatedAt: iso(4) });
  await look(4);
  expect(published).toEqual([EPIC]);
  t3Db.endRun(run, iso(6));
  await look(7);
  expect(published).toEqual([EPIC, EPIC]);
});

test("blockers are sorted by age, and keep their ID over a restart", async () => {
  const { t3Db, look, start } = await setup({
    drafts: [
      linked,
      { patch: { nodes: issues(45, 46, 47) } },
      { min: 30, patch: { nodes: { "issue:44": { status: "blocked" } } }, summary: "Needs a login" },
      { min: 31, patch: { nodes: { "issue:44": { status: "blocked" } } }, summary: "Still needs a login" },
      { min: 20, patch: { nodes: { "issue:45": { status: "failed" } } }, summary: "Tests fail" },
      { min: 40, actor: "child:46", summary: "Waiting for #47", patch: { nodes: { "issue:46": { status: "waiting" }, "issue:47": { status: "merged" } } } },
    ],
  });
  t3Db.thread("boss").run("boss", { status: "failed", startedAt: iso(1), endedAt: iso(50), failure: { class: "usage_limit" } });
  t3Db.thread("a", { launchedFrom: "boss" }).run("a", { status: "failed", startedAt: iso(1), endedAt: iso(10), failure: { class: "provider_error" } });
  const before = await look(60);
  expect(before.health.blockers.map(({ kind, node, since }) => [kind, node, since])).toEqual([
    ["failed", "issue:43", iso(10)],
    ["failed", "issue:45", iso(20)],
    ["blocked", "issue:44", iso(30)],
    ["released", "issue:46", iso(40)],
    ["limit", null, iso(50)],
  ]);
  expect(before.health.blockers[2]?.summary).toBe("Still needs a login");
  expect(before.health.state).toBe("blocked");
  const again = await start().look(61);
  expect(again.health.blockers).toEqual(before.health.blockers);
  expect(new Set(again.health.blockers.map(({ id }) => id)).size).toBe(5);
});

test("an epic with blockers goes on while an agent works", async () => {
  const { look } = await setup({ t3: false, drafts: [{ min: 1, patch: patch43({ status: "blocked" }) }] });
  // `issue:44` runs, and the phase does not count.
  expect((await look(2)).health).toMatchObject({ state: "running", running: 1, total: 2, blockers: [{ kind: "blocked" }] });
  const alone = await setup({ t3: false, drafts: [{ min: 1, patch: { nodes: { "issue:43": { status: "blocked" }, "issue:44": null } } }] });
  expect((await alone.look(2)).health).toMatchObject({ state: "blocked", running: 0, total: 1 });
});

test("a node that is quiet for too long is a blocker", async () => {
  const { look } = await setup({ t3: false, drafts: [{ min: 1, patch: patch43({ status: "waiting" }) }] });
  expect((await look(60)).kinds).not.toContain("quiet issue:43");
  const { health } = await look(61);
  expect(health.blockers.find(({ node }) => node === "issue:43")).toMatchObject({ kind: "quiet", since: iso(1) });
});

test("a link that only the record knows gives the sessions their thread", async () => {
  const { t3Db, look, truth, root } = await setup();
  await writeFile(join(root, "app/.git/info/oneshot-state.md"), "epic_ticket: #42\nepic_child: 43 ticket=#43 thread=mcp:a status=running\n");
  await writeFile(join(root, "t3/environment-id"), "0000-here\n");
  t3Db.thread("mcp:a").run("mcp:a", { startedAt: iso(1) });
  const shown = (await look(5)).truth.nodes["issue:43"]?.thread;
  expect(shown).toMatchObject({ url: "t3-thread://v2/0000-here/mcp%3Aa", linked_by: "record" });
  expect([truth.linkedThread(EPIC, "issue:43"), truth.linkedThread(EPIC, "issue:44")]).toEqual(["mcp:a", null]);
});

test("30,000 threads in the repo of the epic do not stop the server", async () => {
  const { t3Db, truth, view, root } = await setup({
    drafts: [{ patch: { nodes: issues(...Array.from({ length: 50 }, (_, n) => 100 + n)) } }],
  });
  const prs = [{ repository: "example/app", number: 51, url: PR.url, snapshot: { state: "open", syncedAt: iso(1) } }];
  t3Db.db.transaction(() => {
    for (let n = 0; n < 30_000; n += 1) t3Db.thread(`t${n}`, { worktree: `${root}/app/${n}`, branch: `feat/${n}-x`, prs: n % 2 ? prs : [] });
  })();
  let [longest, last] = [0, performance.now()];
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last - 2);
    last = now;
  }, 2);
  await truth.refresh();
  clearInterval(timer);
  console.log(`30,000 threads: links and truth stopped the server for at most ${longest.toFixed(1)} ms`);
  expect(view().truth.nodes["issue:120"]?.thread).toMatchObject({ linked_by: "branch" });
  expect(longest).toBeLessThan(100);
  // A busy host can stop any process for that long.
}, { timeout: 60_000, retry: 2 });

test("callers during a reading get that one, and a stop ends it", async () => {
  const { truth } = await setup();
  const first = truth.refresh();
  expect(truth.refresh()).toBe(first);
  const started = performance.now();
  await truth.stop();
  await first;
  expect(performance.now() - started).toBeLessThan(5_000);
});
