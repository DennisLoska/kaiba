import { describe, expect, test } from "bun:test";
import { deriveWaits, type NodeReading, waitKey } from "../../../server/waits/derive.ts";
import { gpuWaits } from "../../../server/waits/gpu.ts";
import { EpicLog } from "../../../server/waits/log.ts";
import type { EpicEvent, GpuClaim, WaitResource, WorldLease, WorldWait } from "../../../src/shared/contracts.ts";
import type { CpuJobFile } from "../../../src/shared/schemas.ts";
import { at, type Draft, EPIC, history, iso, MINUTE, patch43, PR, stateOf } from "./helpers.ts";

const LIMITS = { warnMs: 20 * MINUTE, stuckMs: 60 * MINUTE };
const QUIET: NodeReading = { isRead: true, sessions: [], question: null };

interface Extra {
  min: number;
  readings?: Record<string, Partial<NodeReading> | undefined>;
  leases?: WorldLease[];
  claims?: GpuClaim[];
  waits?: WorldWait[];
  jobs?: CpuJobFile[];
  floors?: ReadonlyMap<string, number>;
}

function derive(
  events: readonly EpicEvent[],
  { min, readings = {}, leases = [], claims = [], waits = [], jobs = [], floors = new Map() }: Extra,
) {
  const state = stateOf(events);
  const log = new EpicLog();
  for (const event of events) log.apply(event);
  const nodes = new Map<string, NodeReading>();
  for (const id of Object.keys(state.nodes)) {
    const given = Object.hasOwn(readings, id) ? readings[id] : {};
    if (given) nodes.set(id, { ...QUIET, ...given });
  }
  const gpu = gpuWaits({ state, log, claims, waits, now: at(min), messages: [], names: [] });
  const host = { leases, claims, waits, jobs, gpu };
  return deriveWaits({ state, log, readings: nodes, ...host, floors, now: at(min), limits: LIMITS });
}

/** The wait of `issue:43`, or undefined while it is none. */
function wait43(events: readonly EpicEvent[], extra: Extra) {
  return derive(events, extra).find(({ node, isWait }) => node === "issue:43" && isWait);
}

const session = (min: number, extra = {}) => ({
  id: "a".repeat(32),
  provider: "codex" as const,
  matchType: "thread" as const,
  updatedMs: at(min),
  ...extra,
});

const lease = (extra: Partial<WorldLease> = {}): WorldLease => ({
  class: "emulators",
  scope: null,
  slot: 0,
  owner: "child:44",
  epic_id: EPIC,
  acquired_at: iso(0),
  expires_at: iso(500),
  stale: false,
  source: "agent-world",
  device: null,
  need_bytes: null,
  ...extra,
});

const claim = (extra: Record<string, unknown> = {}) =>
  ({
    v: 1,
    type: "change",
    pool: "0000:01:00.0",
    target: "example-render",
    owner: "child:43",
    epic_id: EPIC,
    state: "pending",
    reason: "no-room",
    note: "Needs room",
    acquired_at: iso(1),
    renewed_at: iso(1),
    expires_at: iso(500),
    ...extra,
  }) as GpuClaim;

const waiting = { patch: patch43({ status: "waiting" }) };

describe("the CPU queue", () => {
  const job = (extra: Partial<CpuJobFile> = {}): CpuJobFile => ({
    ...{ v: 1, id: "0123456789ab", state: "waiting", class: "unit", name: "bun test", folder: "example-app" },
    ...{ owner: "child:43", epic_id: EPIC, device: null, threads: null, want: 4, least: 2, ceiling: null },
    ...{ since: iso(3), started_at: null, ticket: 1, pid: 1, pid_start: 1 },
    ...extra,
  });
  const running = history({ min: 1, patch: patch43({ status: "running" }) });

  test("a node whose job is in the line waits for threads, and is never stuck there", () => {
    expect(wait43(running, { min: 500, jobs: [job()] })).toMatchObject({
      ...{ id: `cpu:${iso(3)}`, on: "cpu", since: iso(3), detail: "bun test", level: "waiting" },
    });
  });

  test("a job that runs and the job of somebody else are no wait", () => {
    for (const other of [{ state: "running" }, { owner: "child:44" }, { epic_id: null }, { owner: null }] as const) {
      expect(wait43(running, { min: 5, jobs: [job(other)] })).toBeUndefined();
    }
  });
});

describe("which nodes wait", () => {
  test("a waiting node does, a phase and a finished node do not", () => {
    const events = history({ min: 1, patch: patch43({ status: "waiting" }) });
    expect(wait43(events, { min: 5 })).toMatchObject({
      id: "event:2",
      on: "unknown",
      since: iso(1),
      last_activity_at: iso(1),
      level: "waiting",
      detail: null,
      target: null,
      agents: 0,
    });
    expect(derive(events, { min: 500 }).map(({ node }) => node)).toEqual(["issue:43", "issue:44"]);
    for (const status of ["passed", "merged", "failed", "skipped", "pending", "blocked"]) {
      expect(wait43(history({ patch: patch43({ status }) }), { min: 500 })).toBeUndefined();
    }
  });

  test.each(["closed", "failed"])("nobody waits in an epic that is %s", (status) => {
    expect(derive(history(waiting, { patch: { epic: { status } } }), { min: 500 })).toEqual([]);
  });

  test("a node that works is no wait until it has been quiet for long", () => {
    const events = history({ min: 1, node: "issue:43" });
    expect(wait43(events, { min: 20 })).toBeUndefined();
    expect(wait43(events, { min: 21 })).toMatchObject({
      id: "event:2",
      on: "unknown",
      since: iso(1),
      level: "warning",
    });
    expect(wait43(events, { min: 90, readings: { "issue:43": { sessions: [session(80)] } } })).toBeUndefined();
    const later = { "issue:43": { sessions: [session(30)] } };
    expect(wait43(events, { min: 90, readings: later })).toMatchObject({ since: iso(30), level: "stuck" });
  });

  test("without a reading, nobody knows whether it is quiet", () => {
    for (const reading of [undefined, { isRead: false }]) {
      const readings = { "issue:43": reading };
      expect(wait43(history(waiting), { min: 500, readings })?.level).toBe("waiting");
      expect(wait43(history(), { min: 500, readings })).toBeUndefined();
    }
  });
});

describe("what it waits for", () => {
  const council = { min: 2, kind: "council.started", patch: patch43({ council: { round: 2, verdict: null } }) } as const;
  const checks = { min: 3, kind: "ci.started", patch: patch43({ pr: PR, ci: { state: "pending" } }) } as const;

  test("a council, and before it the checks only in time", () => {
    expect(wait43(history(council, checks), { min: 5 })).toMatchObject({
      on: "child",
      detail: "Council round 2",
      since: iso(2),
      id: "event:2",
    });
  });

  test("checks", () => {
    expect(wait43(history(checks), { min: 5 })).toMatchObject({
      on: "ci",
      detail: "PR #51",
      since: iso(3),
      id: "event:2",
    });
  });

  test("the user, before anything else", () => {
    const question = { id: "77.1", ts: iso(4) };
    const events = history(council, { min: 3, actor: "child:43", data: { waits_on: { kind: "ci" } } });
    const readings = { "issue:43": { sessions: [session(4)], question } };
    expect(wait43(events, { min: 5, readings })).toMatchObject({
      on: "user",
      id: "question:77.1",
      since: iso(4),
      detail: null,
    });
  });

  test("what the child named, before the council", () => {
    const named = (waits_on: unknown) => history(council, { min: 3, actor: "child:43", data: { waits_on } });
    expect(wait43(named({ kind: "child", node: "issue:44" }), { min: 5 })).toMatchObject({
      on: "child",
      target: "issue:44",
      detail: "#44",
      id: "event:3",
      since: iso(3),
    });
    expect(wait43(named({ kind: "lease", class: "repo-release" }), { min: 5 })).toMatchObject({
      on: "lease",
      detail: "repo-release",
      target: null,
    });
    // Neither an unknown node nor the node itself is something to wait for, so only the kind counts.
    for (const node of ["issue:99", "issue:43"]) {
      const waits_on = { kind: "child", node };
      expect(wait43(named(waits_on), { min: 5 })).toMatchObject({ id: "event:2", target: null, detail: "Council round 2" });
      const alone = history({ min: 3, actor: "child:43", data: { waits_on } });
      expect(wait43(alone, { min: 5 })).toMatchObject({ id: "event:2", on: "child", target: null, detail: null });
    }
  });

  describe("several nodes", () => {
    const nodes = (statuses: Record<number, string>): Draft => ({
      min: 1,
      patch: {
        nodes: Object.fromEntries(
          Object.entries(statuses).map(([key, status]) => [`issue:${key}`, { type: "issue", label: key, status }]),
        ),
      },
    });
    const wait = (statuses: Record<number, string>, said: Draft) =>
      wait43(history(nodes({ 45: "running", 46: "running", 47: "running", ...statuses }), waiting, said), { min: 5 });
    const text: Draft = { min: 2, actor: "child:43", summary: "Waiting for #45, #46 and #47" };
    const data = (waits_on: unknown): Draft => ({ min: 2, actor: "child:43", data: { waits_on } });

    test.each<[string, Draft]>([
      ["in a text", text],
      ["as a list", data({ kind: "child", node: ["issue:45", "issue:46", "issue:47"] })],
      ["as `nodes`", data({ kind: "child", nodes: ["issue:45", "issue:43", "issue:46", "issue:47", "issue:45"] })],
    ])("%s: the first that has not ended", (_how, said) => {
      expect(wait({}, said)).toMatchObject({ on: "child", target: "issue:45", detail: "#45", id: "event:4" });
      expect(wait({ 45: "merged" }, said)).toMatchObject({ target: "issue:46", detail: "#46", id: "event:4" });
      expect(wait({ 45: "passed", 46: "skipped" }, said)).toMatchObject({ target: "issue:47", id: "event:4" });
      // One that failed can still go on.
      expect(wait({ 45: "merged", 46: "failed" }, said)).toMatchObject({ target: "issue:46" });
      expect(wait({ 45: "merged", 46: "merged", 47: "merged" }, said)).toMatchObject({ on: "unknown", target: null });
    });

    test.each<[string, Draft]>([
      ["in a text", { min: 2, actor: "child:43", summary: "Waiting for #45 and #999" }],
      ["as a list", data({ kind: "child", node: ["issue:45", "issue:999"] })],
      ["as something else", data({ kind: "child", nodes: ["issue:45", 7] })],
    ])("does not end while one of them is unknown: %s", (_how, said) => {
      expect(wait({}, said)).toMatchObject({ on: "child", target: "issue:45" });
      expect(wait({ 45: "merged" }, said)).toMatchObject({ on: "child", target: null, detail: null, id: "event:4" });
    });

    test("is the same wait when the agent names fewer of them, and another one for other nodes", () => {
      const later = (summary: string) => wait43(history(nodes({ 45: "merged", 46: "running", 47: "running" }), waiting, text, { min: 3, actor: "child:43", summary }), { min: 5 });
      expect(later("Still waiting for #46")).toMatchObject({ id: "event:4", since: iso(2), target: "issue:46" });
      expect(later("Waiting for #47 and #45")).toMatchObject({ id: "event:4", target: "issue:47" });
      expect(later("Waiting for #44")).toMatchObject({ id: "event:5", target: "issue:44" });
    });

    test("by the number of a pull request", () => {
      const withPr = (key: number, number: number, repo = "app") => ({
        patch: { nodes: { [`issue:${key}`]: { pr: { ...PR, number, url: `https://github.com/example/${repo}/pull/${number}` } } } },
      });
      const said: Draft = { min: 2, actor: "child:43", summary: "Waiting for #51 to merge" };
      const of = (...drafts: Draft[]) => wait43(history(nodes({ 45: "running", 46: "running" }), waiting, ...drafts, said), { min: 5 });
      expect(of(withPr(45, 51))).toMatchObject({ target: "issue:45", detail: "#45" });
      // Two repos can both have one with that number.
      expect(of(withPr(45, 51), withPr(46, 51, "site"))).toMatchObject({ on: "unknown", target: null });
      expect(of(withPr(43, 51))).toMatchObject({ on: "unknown", target: null });
    });
  });

  test("a graphics card, by its own pending claim", () => {
    expect(wait43(history(waiting), { min: 5, claims: [claim()] })).toMatchObject({
      on: "gpu",
      detail: "example-render",
      since: iso(1),
      id: `gpu:0000:01:00.0:example-render:${iso(1)}`,
    });
    const others = [
      claim({ owner: "child:44" }),
      claim({ epic_id: "example-app-77" }),
      claim({ state: "held" }),
      claim({ expires_at: iso(4) }),
    ];
    expect(wait43(history(waiting), { min: 5, claims: others })?.on).toBe("unknown");
  });

  test("the coordinator, after the child has handed its work back", () => {
    const events = history(waiting, { min: 4, kind: "child.finished", actor: "child:43", summary: "Waiting for CI" });
    expect(wait43(events, { min: 5 })).toMatchObject({ on: "coordinator", id: "event:3", since: iso(4) });
  });

  test.each([
    ["Round 1 fixes pushed, waiting for CI before round 2", "ci", null, null],
    ["PR #51 waits on the checks of #44", "ci", null, null],
    ["Blocked on checks", "ci", null, null],
    ["Waiting for #44 to merge, then one rebase and CI", "child", "#44", "issue:44"],
    ["PR waits for #99, #43 and #44", "child", "#44", "issue:44"],
    ["waiting for a heavy-tmp-db lease (both slots taken)", "lease", "heavy-tmp-db", null],
    ["Waiting for a free emulator", "lease", "emulators", null],
    ["waiting for the release lease", "lease", "repo-release", null],
    ["waiting for a lease", "lease", null, null],
    ["Waiting for the GPU", "gpu", null, null],
  ])("by its text: %s", (summary, on, detail, target) => {
    const events = history({ ...waiting }, { min: 2, kind: "child.checkpoint", actor: "child:43", summary });
    expect(wait43(events, { min: 5 })).toMatchObject({ on, detail, target, id: "event:3", since: iso(2) });
    const activity = history({ min: 1, patch: patch43({ status: "waiting", activity: summary }) });
    expect(wait43(activity, { min: 5 })).toMatchObject({ on, detail, target, id: "event:2", since: iso(1) });
  });

  test.each([
    "CI is green",
    "No longer waiting for CI",
    "waiting for lower load (117.72)",
    "Waiting for #440",
    "Waiting for lower load. CI is green",
    "The awaiting lease code works",
  ])("no kind from: %s", (summary) => {
    const events = history(waiting, { min: 2, actor: "child:43", summary });
    expect(wait43(events, { min: 5 })).toMatchObject({ on: "unknown", id: "event:2" });
  });
});

describe("the last activity", () => {
  const wait = (extra: Extra, ...more: readonly Draft[]) => wait43(history(waiting, ...more), extra);
  const named = (waits_on: unknown) => ({ min: 1, actor: "child:43", data: { waits_on } }) as const;

  test("events and sessions of the node count", () => {
    expect(wait({ min: 90 }, { min: 30, node: "issue:43" })?.last_activity_at).toBe(iso(30));
    const readings = { "issue:43": { sessions: [session(40), session(88, { id: "b".repeat(32) })] } };
    expect(wait({ min: 90, readings })).toMatchObject({
      last_activity_at: iso(88),
      level: "waiting",
      agents: 1,
    });
  });

  test("a session that only mentions the node does not count, neither here nor as an agent", () => {
    const readings = { "issue:43": { sessions: [session(30), session(89, { id: "b".repeat(32), matchType: "mention" })] } };
    expect(wait({ min: 90, readings })).toMatchObject({ last_activity_at: iso(30), level: "stuck", agents: 0 });
  });

  test("the level goes by the quiet time", () => {
    expect(wait({ min: 19.9 })?.level).toBe("waiting");
    expect(wait({ min: 20 })?.level).toBe("warning");
    expect(wait({ min: 59.9 })?.level).toBe("warning");
    expect(wait({ min: 60 })?.level).toBe("stuck");
  });

  test("a wait for another node lives with that node, one level deep", () => {
    const onOther = named({ kind: "child", node: "issue:44" });
    expect(wait({ min: 90 }, onOther, { min: 50, node: "issue:44" })?.last_activity_at).toBe(iso(50));
    const readings = { "issue:44": { sessions: [session(70)] } };
    expect(wait({ min: 90, readings }, onOther)).toMatchObject({ last_activity_at: iso(70), agents: 0 });
  });

  test("no level is raised before the node that it waits for was read", () => {
    const onOther = named({ kind: "child", node: "issue:44" });
    const level = (reading: Partial<NodeReading> | undefined, ...more: Draft[]) =>
      wait({ min: 90, readings: { "issue:44": reading } }, onOther, ...more)?.level;
    expect(level({ isRead: false })).toBe("waiting");
    expect(level(undefined)).toBe("waiting");
    expect(level({})).toBe("stuck");
    // Nobody reads the sessions of a node that is done.
    expect(level(undefined, { min: 2, patch: { nodes: { "issue:44": { status: "merged" } } } })).toBe("stuck");
  });

  test("checks count as running for two hours", () => {
    const pending = { min: 10, patch: patch43({ ci: { state: "pending" } }) };
    expect(wait({ min: 100 }, pending)?.last_activity_at).toBe(iso(100));
    expect(wait({ min: 145 }, pending)).toMatchObject({ last_activity_at: iso(130), level: "waiting" });
    expect(wait({ min: 190 }, pending)?.level).toBe("stuck");
    // The agent only says so, and no event reports the checks.
    expect(wait({ min: 100 }, named({ kind: "ci" }))?.last_activity_at).toBe(iso(100));
    // They ended, and the agent did not go on.
    const passed = { min: 20, patch: patch43({ ci: { state: "passed" } }) };
    expect(wait({ min: 100 }, named({ kind: "ci" }), pending, passed)).toMatchObject({
      on: "ci",
      last_activity_at: iso(20),
      level: "stuck",
    });
    // Those of the last commit ended before this wait.
    const late = { ...named({ kind: "ci" }), min: 30 };
    expect(wait({ min: 100 }, pending, passed, late)?.last_activity_at).toBe(iso(100));
  });

  test("a wait that is said again keeps its ID, and its checks are those of the last time", () => {
    const again = { ...named({ kind: "ci" }), min: 100 };
    expect(wait({ min: 200 }, named({ kind: "ci" }), again)).toMatchObject({
      id: "event:3",
      since: iso(1),
      last_activity_at: iso(200),
    });
  });

  test("a lease lives while somebody else has one of that class", () => {
    const onLease = named({ kind: "lease", class: "emulators" });
    const last = (given: WorldLease) => wait({ min: 90, leases: [given] }, onLease)?.last_activity_at;
    expect(last(lease())).toBe(iso(90));
    expect(last(lease({ owner: "child:43", epic_id: "example-app-77" }))).toBe(iso(90));
    for (const other of [
      lease({ owner: "child:43" }),
      lease({ class: "heavy-tmp-db" }),
      lease({ stale: true }),
      lease({ expires_at: iso(90) }),
    ]) {
      expect(last(other)).toBe(iso(1));
    }
  });

  test("a lease of another repo does not count", () => {
    const onLease = named({ kind: "lease", class: "repo-release" });
    const held = (scope: string) => [lease({ class: "repo-release", scope })];
    expect(wait({ min: 90, leases: held("example/app") }, onLease)?.last_activity_at).toBe(iso(90));
    expect(wait({ min: 90, leases: held("example/docs") }, onLease)?.last_activity_at).toBe(iso(1));
  });

  test("a graphics card lives while somebody else uses it", () => {
    const use = (extra = {}) => claim({ type: "use", owner: "child:44", target: "other", ...extra });
    const last = (given: GpuClaim) => wait({ min: 90, claims: [claim(), given] })?.last_activity_at;
    expect(last(use())).toBe(iso(90));
    for (const other of [use({ pool: "0000:02:00.0" }), use({ owner: "child:43" }), use({ expires_at: iso(89) })]) {
      expect(last(other)).toBe(iso(1));
    }
  });

  test("sessions do not count for the user and the coordinator", () => {
    const sessions = [session(89)];
    const question = { id: "1", ts: iso(2) };
    expect(wait({ min: 90, readings: { "issue:43": { sessions, question } } })).toMatchObject({
      on: "user",
      last_activity_at: iso(2),
      level: "stuck",
    });
    const finished = { min: 3, kind: "child.finished", actor: "child:43" } as const;
    expect(wait({ min: 900, readings: { "issue:43": { sessions } } }, finished)).toMatchObject({
      on: "coordinator",
      last_activity_at: iso(3),
      level: "warning",
    });
  });

  test("it never goes back for the same wait", () => {
    const floors = new Map([[waitKey("issue:43", "event:2"), at(80)]]);
    expect(wait({ min: 90, floors })).toMatchObject({ last_activity_at: iso(80), level: "waiting" });
    // Also before a quiet node counts as a wait.
    const active = new Map([[waitKey("issue:43", "event:1"), at(80)]]);
    expect(wait43(history(), { min: 90, floors: active })).toBeUndefined();
  });
});

describe("a wait at the gate", () => {
  const onLease = (extra: object = {}): WaitResource =>
    ({ kind: "lease", class: "emulators", scope: null, device: null, need_bytes: null, ...extra }) as WaitResource;
  const onGpu = (type: "use" | "change" = "use"): WaitResource => ({
    kind: "gpu",
    type,
    pool: "0000:01:00.0",
    target: "example-render",
    need_bytes: null,
  });
  const gate = (extra: Partial<WorldWait> = {}): WorldWait => ({
    id: "a".repeat(32),
    owner: "child:43",
    epic_id: EPIC,
    resource: onLease(),
    reason: "full",
    blocked_by: [{ owner: "child:44", epic_id: EPIC }],
    deadlock: null,
    since: iso(3),
    asked_at: iso(88),
    expires_at: iso(98),
    ...extra,
  });
  const says = (min: number, summary: string, data = {}): Draft => ({ min, actor: "child:43", summary, data });

  test("is one of the node, for as long as the agent asks", () => {
    expect(wait43(history(), { min: 90, waits: [gate()] })).toMatchObject({
      on: "lease",
      id: `lease:emulators:${iso(3)}`,
      since: iso(3),
      detail: "emulators",
      target: "issue:44",
      last_activity_at: iso(90),
      level: "waiting",
    });
    expect(wait43(history(), { min: 90, waits: [gate({ resource: onGpu() })] })).toMatchObject({
      on: "gpu",
      id: `gpu:0000:01:00.0:example-render:${iso(3)}`,
      since: iso(3),
      detail: "example-render",
      target: "issue:44",
      last_activity_at: iso(90),
      level: "waiting",
    });
  });

  test("is only that of its own agent in this epic", () => {
    for (const other of [{ owner: "child:44" }, { owner: "coordinator" }, { epic_id: "example-app-77" }, { epic_id: null }]) {
      expect(wait43(history(waiting), { min: 5, waits: [gate(other)] })?.on).toBe("unknown");
    }
    const release = { nodes: { "release:app": { type: "release", label: "Release", status: "running" } } };
    const resource = onLease({ class: "repo-release", scope: "example/app" });
    const waits = [gate({ owner: "coordinator", resource })];
    expect(derive(history({ patch: release }), { min: 5, waits }).find(({ node }) => node === "release:app")).toMatchObject({
      on: "lease",
      id: `lease:repo-release:example/app:${iso(3)}`,
      detail: "repo-release",
      isWait: true,
    });
  });

  test("names the emulator, and a holder only when it is another node of the epic", () => {
    const shown = (blocked_by: WorldWait["blocked_by"]) =>
      wait43(history(), { min: 5, waits: [gate({ resource: onLease({ device: "emulator-5554" }), blocked_by })] });
    const names = (...owners: string[]) => owners.map((owner) => ({ owner, epic_id: EPIC }));
    expect(shown(names("child:43", "coordinator", "child:99", "child:44"))).toMatchObject({
      detail: "emulator-5554",
      target: "issue:44",
    });
    expect(shown(names("child:43", "coordinator", "child:99"))?.target).toBeNull();
    expect(shown([{ owner: "child:44", epic_id: null }])?.target).toBeNull();
  });

  test("gives an event that says the same a detail and a target, and nothing else", () => {
    const resource = onLease({ device: "emulator-5554" });
    for (const event of [
      says(5, "Waiting for a lease"),
      says(5, "Waiting for an emulator"),
      says(5, "Going on", { waits_on: { kind: "lease" } }),
      says(5, "Going on", { waits_on: { kind: "lease", class: "emulators" } }),
      { min: 5, patch: patch43({ activity: "Waiting for an emulator" }) },
    ]) {
      const alone = wait43(history(event), { min: 90 });
      expect(alone).toMatchObject({ id: "event:2", since: iso(5), level: "stuck" });
      expect(wait43(history(event), { min: 90, waits: [gate({ resource })] })).toEqual({
        ...alone!,
        detail: "emulator-5554",
        target: "issue:44",
        last_activity_at: iso(90),
        level: "waiting",
      });
    }
  });

  test("counts less than what counts more than a pending claim, and more than any other text", () => {
    const waits = [gate()];
    const ci = { min: 2, patch: patch43({ ci: { state: "pending" } }) };
    const council = { min: 2, patch: patch43({ council: { round: 1, verdict: null } }) };
    const question = { id: "7", ts: iso(4) };
    expect(wait43(history(ci), { min: 5, waits })).toMatchObject({ on: "ci", target: null });
    expect(wait43(history(council), { min: 5, waits })).toMatchObject({ on: "child", target: null });
    expect(wait43(history(), { min: 5, waits, readings: { "issue:43": { question } } })?.on).toBe("user");
    // It named another class, so this is another wait.
    const named = says(4, "Going on", { waits_on: { kind: "lease", class: "heavy-tmp-db" } });
    expect(wait43(history(named), { min: 5, waits })).toMatchObject({ id: "event:2", detail: "heavy-tmp-db", target: null });
    for (const text of ["Waiting for CI", "Waiting for #44", "Waiting for a heavy-tmp-db lease", "Working"]) {
      expect(wait43(history(says(4, text)), { min: 5, waits })?.id).toBe(`lease:emulators:${iso(3)}`);
    }
  });

  test("for a graphics card keeps the ID of a pending claim and of an event", () => {
    const change = gate({ resource: onGpu("change"), since: iso(1) });
    const before = wait43(history(), { min: 90, claims: [claim()] });
    expect(before).toMatchObject({ id: `gpu:0000:01:00.0:example-render:${iso(1)}`, level: "stuck" });
    expect(wait43(history(), { min: 90, claims: [claim()], waits: [change] })).toEqual({
      ...before!,
      target: "issue:44",
      last_activity_at: iso(90),
      level: "waiting",
    });
    const said = history(says(2, "Waiting for the GPU"));
    expect(wait43(said, { min: 90, waits: [gate({ resource: onGpu() })] })).toMatchObject({
      id: "event:2",
      since: iso(2),
      detail: "example-render",
      target: "issue:44",
      last_activity_at: iso(90),
    });
  });

  test("keeps the agent alive while it asks for another program than that of its claim", () => {
    const other = gate({ resource: { ...onGpu(), target: "example-voice" } as WaitResource });
    expect(wait43(history(), { min: 90, claims: [claim()], waits: [other] })).toMatchObject({
      detail: "example-render",
      target: null,
      level: "waiting",
    });
  });
});
