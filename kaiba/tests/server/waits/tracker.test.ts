import { afterEach, describe, expect, test } from "bun:test";
import { withOrigin } from "../../../src/shared/origin.ts";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KaibaDb } from "../../../server/db.ts";
import type { MatchedSession, SessionAdapter } from "../../../server/sessions/adapter.ts";
import { createOpenCodeAdapter } from "../../../server/sessions/opencode.ts";
import { SessionService } from "../../../server/sessions/service.ts";
import type { GateWait } from "../../../server/gate-waits.ts";
import { type WaitTracker, type WaitTrackerOptions, createWaitTracker } from "../../../server/waits/tracker.ts";
import type { EpicEvent, EpicState, EpicStatus, GpuClaim, WorldLease } from "../../../src/shared/contracts.ts";
import type { MatchType, SendMode } from "../../../src/shared/sessions.ts";
import type { NodeWait } from "../../../src/shared/waits.ts";
import {
  lockDatabase,
  makeHost,
  makeTempDir,
  OPENCODE_SCHEMA,
  sessionRecord,
  until,
  uuid,
  writeDatabase,
} from "../sessions/helpers.ts";
import { at, type Draft, EPIC, history, iso, MINUTE, patch43, stateOf } from "./helpers.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface FakeSession {
  node: string;
  matchType: MatchType;
  /** Minutes after the start of the epic. */
  min: number;
  sendMode?: SendMode;
  /** Since when its provider says that it waits for an answer. */
  asks?: number;
}

/** An epic in which `issue:43` waits since minute 1, and its only session has been quiet since minute 2. */
async function setup({
  drafts = [{ min: 1, patch: patch43({ status: "waiting" }) }] as Draft[],
  now = 10,
  sessions = { 1: { node: "issue:43", matchType: "thread", min: 2 } } as Record<number, FakeSession>,
  autoMessage = false,
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "kaiba-waits-test-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "kaiba.sqlite");
  const connect = () => {
    const db = new KaibaDb(path);
    cleanups.push(() => db.close());
    return db;
  };
  const db = connect();
  const clock = { min: now };
  const host = {
    sessions,
    held: false as boolean | null,
    sent: [] as { id: string; text: string }[],
    lastText: "Working",
    noTail: false,
    /** What the trackers asked for, by name. */
    calls: [] as string[],
    broken: false,
    leases: [] as WorldLease[],
    claims: [] as GpuClaim[],
    waits: [] as GateWait[],
    send: async (): Promise<void> => {},
    onList: async (): Promise<void> => {},
  };
  const find = (nativeId: string) => host.sessions[Number(nativeId.slice(-12))];
  const adapter: SessionAdapter = {
    provider: "codex",
    async list(query) {
      host.calls.push(`list ${query.nodeId}`);
      await host.onList();
      if (host.broken) throw new Error("The adapter is broken");
      return Object.entries(host.sessions).flatMap(([n, { node, matchType, min, asks }]): MatchedSession[] =>
        node === query.nodeId
          ? [{ ...sessionRecord({ nativeId: uuid(Number(n)), updatedMs: at(min), title: `Session ${n}` }), matchType, question: asks === undefined ? null : { id: iso(asks), ts: iso(asks) } }]
          : [],
      );
    },
    async tail(id) {
      host.calls.push("tail");
      if (host.noTail) return null;
      const { length } = id;
      return {
        entries: [{ id: `${length}`, role: "tool", text: host.lastText, truncated: false, ts: iso(2) }],
        reset: true,
        cursor: null,
      };
    },
    async sendMode(id) {
      host.calls.push("sendMode");
      return { sendMode: find(id)?.sendMode ?? "when-idle", sendReason: null };
    },
    async isHeld() {
      host.calls.push("isHeld");
      return host.held;
    },
    async send(id, text) {
      host.sent.push({ id, text });
      await host.send();
    },
  };
  const hostWithAdapter = Object.assign(host, { adapter });

  const events: Draft[] = [...drafts];
  const ingest = (status: EpicStatus = "active") => {
    const all: EpicEvent[] = history(...events);
    const state = stateOf(all);
    state.epic.status = status;
    db.reingestEpic({
      epicId: EPIC,
      sourceDir: "/epic",
      state,
      events: all,
      hazards: [],
      handoffs: [],
      summary: null,
      cursors: [],
    });
  };
  ingest();

  const published: string[] = [];
  const track = (extra: Partial<WaitTrackerOptions> = {}): { tracker: WaitTracker; service: SessionService } => {
    const database = extra.db ?? db;
    const service = new SessionService({
      db: database,
      adapters: [adapter],
      now: () => at(clock.min),
      delivery: { retryMs: 5, now: () => at(clock.min) },
    });
    const tracker = createWaitTracker({
      db: database,
      sessions: service,
      readLeases: async () => host.leases,
      readClaims: async () => host.claims,
      readWaits: async () => host.waits,
      publish: (epicId) => published.push(epicId),
      settings: { warnMs: 20 * MINUTE, stuckMs: 60 * MINUTE, pollMs: 5, autoMessage },
      now: () => at(clock.min),
      ...extra,
    });
    cleanups.push(async () => {
      await tracker.stop();
      await service.stop();
    });
    return { tracker, service };
  };
  const main = track();
  const view = (tracker = main.tracker) => {
    const state = db.getEpicMeta(EPIC)?.state;
    if (!state) throw new Error("No epic");
    return tracker.view(state);
  };
  const wait = (tracker?: WaitTracker): NodeWait | undefined => view(tracker).waits[0];
  /** Passes the time in the steps of the real server, so it never looks like a suspended host. */
  const passTo = async (min: number, tracker = main.tracker) => {
    while (clock.min < min) {
      clock.min = Math.min(min, clock.min + 1);
      await tracker.refresh();
    }
  };
  const add = (...more: Draft[]) => {
    events.push(...more);
    ingest();
  };
  return { ...main, db, connect, clock, host: hostWithAdapter, ingest, add, published, track, view, wait, passTo };
}

/** The current wait, asked for with its best target. */
function requestOf(wait: NodeWait | undefined) {
  const [target] = wait?.offer?.targets ?? [];
  return { waitId: wait?.id ?? "", sessionId: target?.sessionId ?? "" };
}

describe("automatic messages", () => {
  test("are off by default, and the offer says what could be sent", async () => {
    const { host, passTo, wait, view } = await setup();
    await passTo(90);
    expect(wait()).toMatchObject({
      level: "stuck",
      offer: { targets: [{ provider: "codex", title: "Session 1" }] },
    });
    expect(wait()?.offer?.text).toContain("issue:43");
    await Bun.sleep(20);
    expect(host.sent).toEqual([]);
    expect(view().wait_messages).toEqual([]);
  });

  test("go once to an agent that became stuck", async () => {
    const { host, passTo, wait, view } = await setup({ autoMessage: true });
    await passTo(61);
    expect(host.sent).toEqual([]);
    await passTo(63);
    await until(() => view().wait_messages[0]?.status === "delivered", "the delivery");
    expect(host.sent).toMatchObject([{ id: uuid(1) }]);
    expect(view().wait_messages).toMatchObject([
      { node: "issue:43", wait_id: "event:2", automatic: true, sent_at: iso(62), text: expect.any(String) },
    ]);
    expect(host.sent[0]?.text).toBe(withOrigin("automatic", view().wait_messages[0]?.text ?? ""));
    expect(view().wait_messages).toMatchObject([
      { status: "delivered" },
    ]);
    expect(wait()).toMatchObject({ level: "stuck", offer: null });
    await passTo(200);
    expect(host.sent).toHaveLength(1);
  });

  test("are not sent while the autopilot looks after the agents, also not those in the queue", async () => {
    const { host, passTo, track, view } = await setup({ autoMessage: true });
    let hasAutopilot = true;
    const { tracker } = track({ hasAutopilot: () => hasAutopilot });
    await passTo(70, tracker);
    expect(view(tracker).wait_messages).toEqual([]);
    host.held = true;
    hasAutopilot = false;
    await passTo(72, tracker);
    expect(view(tracker).wait_messages).toMatchObject([{ status: "queued" }]);
    hasAutopilot = true;
    host.held = false;
    await until(() => view(tracker).wait_messages[0]?.status === "stopped", "the withdrawal");
    expect(host.sent).toEqual([]);
  });

  test("are not sent for a while after one of the autopilot about the same agent", async () => {
    const { host, passTo, track } = await setup({ autoMessage: true });
    const asked: [string, string][] = [];
    const { tracker } = track({
      hasAutopilot: () => false,
      autopilotSentAt: (epicId, node) => {
        asked.push([epicId, node]);
        return at(60);
      },
    });
    await passTo(110, tracker);
    expect(host.sent).toEqual([]);
    expect(asked[0]).toEqual([EPIC, "issue:43"]);
    await passTo(130, tracker);
    await until(() => host.sent.length > 0, "a message");
  });

  test("are not repeated after a restart, nor by a second server", async () => {
    const { host, passTo, track, connect, clock } = await setup({ autoMessage: true });
    const other = track({ db: connect() });
    await passTo(61);
    await other.tracker.refresh();
    clock.min = 62;
    const first = track();
    await Promise.all([first.tracker.refresh(), other.tracker.refresh()]);
    await until(() => host.sent.length > 0, "a message");
    await passTo(130, track().tracker);
    await Bun.sleep(20);
    expect(host.sent).toHaveLength(1);
  });

  const thread = (min: number, extra: Partial<FakeSession> = {}): FakeSession => ({
    node: "issue:43",
    matchType: "thread",
    min,
    ...extra,
  });
  const waiting: Draft = { min: 1, patch: patch43({ status: "waiting" }) };
  test.each<[string, NonNullable<Parameters<typeof setup>[0]>]>([
    ["it was stuck before the start", { now: 62 }],
    ["two sessions fit equally well", { sessions: { 1: thread(2), 2: thread(1) } }],
    ["one of them takes no message, as it could be the right one", { sessions: { 1: thread(2), 2: thread(1, { sendMode: "unsupported" }) } }],
    ["the best match takes no message", { sessions: { 1: thread(2, { sendMode: "unsupported" }), 2: thread(1, { matchType: "branch" }) } }],
    ["a session only mentions the node", { sessions: { 1: thread(2, { matchType: "mention" }) } }],
    ["there is no session", { sessions: {} }],
    ["it waits for the coordinator", { drafts: [waiting, { min: 2, kind: "child.finished", actor: "child:43" }] }],
  ])("do not go out when %s", async (_why, options) => {
    const { host, passTo, view } = await setup({ ...options, autoMessage: true });
    await passTo(150);
    await Bun.sleep(20);
    expect(host.sent).toEqual([]);
    expect(view().wait_messages).toEqual([]);
  });

  test("do not go out while the agent waits for the user", async () => {
    const { host, passTo, wait } = await setup({ autoMessage: true });
    host.lastText = "AskUserQuestion";
    await passTo(150);
    expect(wait()).toMatchObject({ on: "user", level: "stuck", offer: null });
    expect(host.sent).toEqual([]);
  });

  test("do not go out while the provider of a session says that it asks", async () => {
    const { host, passTo, wait } = await setup({
      autoMessage: true,
      sessions: { 1: { node: "issue:43", matchType: "worktree", min: 2, asks: 2 } },
    });
    // Its log shows no question, for example because it is one for a permission.
    await passTo(200);
    await Bun.sleep(20);
    expect(wait()).toMatchObject({ on: "user", since: iso(2), offer: null });
    expect(host.sent).toEqual([]);
    // Without a change of the session, its log says again what it waits for.
    delete (host.sessions[1] as FakeSession).asks;
    await passTo(201);
    expect(wait()?.on).toBe("unknown");
  });

  test("are withdrawn when the agent asks before they are sent", async () => {
    const { host, passTo, wait, view } = await setup({ autoMessage: true });
    host.held = true;
    await passTo(63);
    expect(view().wait_messages).toMatchObject([{ status: "queued" }]);
    (host.sessions[1] as FakeSession).asks = 63;
    host.held = false;
    await until(() => view().wait_messages[0]?.status !== "queued", "the end of the message");
    expect(view().wait_messages[0]?.status).not.toBe("delivered");
    expect(host.sent).toEqual([]);
    expect(wait()?.on).toBe("user");
  });

  test("go only out in an active epic", async () => {
    const { host, ingest, passTo, wait } = await setup({ autoMessage: true });
    ingest("blocked");
    await passTo(150);
    expect(wait()?.offer?.targets).toHaveLength(1);
    expect(host.sent).toEqual([]);
  });

  test("leave a node alone for the time of the threshold after a message", async () => {
    const { host, passTo, add, view } = await setup({ autoMessage: true });
    await passTo(62);
    await until(() => host.sent.length === 1, "the first message");
    // Another wait begins, but its last sign of life is old.
    add({ min: 3, patch: patch43({ status: "running" }) }, { min: 4, patch: patch43({ status: "waiting" }) });
    await passTo(121);
    expect(host.sent).toHaveLength(1);
    add({ min: 121, patch: patch43({ status: "running" }) }, { min: 122, patch: patch43({ status: "waiting" }) });
    await passTo(183);
    await until(() => host.sent.length === 2, "the message for the third wait");
    expect(view().wait_messages).toMatchObject([{ wait_id: "event:6" }]);
  });

  test("do not go out when a provider cannot be read", async () => {
    const { host, passTo, wait } = await setup({ autoMessage: true });
    await passTo(50);
    host.broken = true;
    await passTo(150);
    expect(wait()?.level).toBe("stuck");
    expect(host.sent).toEqual([]);
  });

  test("are not repeated when the agent answers that it still waits for the same", async () => {
    const waits = (min: number): Draft => ({ min, actor: "child:43", summary: "Waiting for #44" });
    const { host, passTo, add, view, wait } = await setup({
      autoMessage: true,
      drafts: [waits(1), { min: 2, patch: { nodes: { "issue:44": { status: "failed" } } } }],
    });
    await passTo(63);
    await until(() => host.sent.length === 1, "the message");
    add({ ...waits(63), summary: "Still waiting for #44", data: { waits_on: { kind: "child", node: "issue:44" } } });
    (host.sessions[1] as FakeSession).min = 63;
    await passTo(64);
    expect(wait()).toMatchObject({ id: "event:2", since: iso(1), level: "waiting" });
    await passTo(200);
    await Bun.sleep(20);
    expect(wait()).toMatchObject({ id: "event:2", level: "stuck", offer: null });
    expect(view().wait_messages).toHaveLength(1);
    expect(host.sent).toHaveLength(1);
  });

  test("do not go out while nobody knows whether the agent asks the user", async () => {
    const { host, passTo, wait } = await setup({ autoMessage: true });
    host.noTail = true;
    await passTo(70);
    expect(wait()).toMatchObject({ level: "stuck", offer: { targets: [{ title: "Session 1" }] } });
    expect(host.sent).toEqual([]);
    host.noTail = false;
    await passTo(71);
    await until(() => host.sent.length === 1, "the message");
  });

  test("do not go out when nobody knows every session that could take them", async () => {
    const { host, service, track, passTo, wait } = await setup({ autoMessage: true });
    let isComplete = false;
    const { tracker } = track({
      sessions: {
        activity: (...args) => service.activity(...args),
        lastEntry: (id) => service.lastEntry(id),
        strongMatches: async (...args) => {
          const found = await service.strongMatches(...args);
          return found && { ...found, isComplete };
        },
        hasRoom: (id) => service.hasRoom(id),
        send: (...args) => service.send(...args),
      },
    });
    await passTo(70, tracker);
    expect(wait(tracker)?.offer?.targets).toHaveLength(1);
    expect(host.sent).toEqual([]);
    isComplete = true;
    await passTo(80, tracker);
    await until(() => host.sent.length === 1, "the message");
  });

  test("wait in the queue while the host cannot be read", async () => {
    const { host, clock, passTo, view } = await setup({ autoMessage: true });
    host.held = true;
    await passTo(63);
    expect(view().wait_messages).toMatchObject([{ status: "queued" }]);
    host.noTail = true;
    (host.sessions[1] as FakeSession).min = 2.5;
    host.held = false;
    const reads = () => host.calls.filter((call) => call === "list issue:43").length;
    const before = reads();
    await Bun.sleep(60);
    expect(host.sent).toEqual([]);
    expect(view().wait_messages).toMatchObject([{ status: "queued" }]);
    // The queue tries every 5 ms here, and the host is read no more often than by the loop.
    expect(reads() - before).toBe(2);
    host.noTail = false;
    clock.min = 64;
    await until(() => host.sent.length === 1, "the message");
  });

  test("do not reach an agent that asks the user when its database is locked", async () => {
    const root = await makeTempDir();
    const dir = join(root, "opencode");
    await mkdir(dir);
    const path = join(dir, "opencode.db");
    const thread = "ses_0123456789abcdef";
    writeDatabase(path, OPENCODE_SCHEMA, [
      ["INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?)", thread, null, root, "Store", at(2), 10, 20],
      ["INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)", "m1", thread, "assistant", 1, at(2), "{}"],
      ["INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)", "m1", thread, 0, "tool", at(2), JSON.stringify({ name: "question" })],
    ]);
    const { options } = await makeHost(root);
    const url = `t3-thread://v2/here/${thread}`;
    const { db, host, clock, track, passTo, wait } = await setup({
      autoMessage: true,
      drafts: [{ min: 1, patch: patch43({ status: "waiting", thread: { url, status: "completed" } }) }],
    });
    const sessions = new SessionService({
      db,
      adapters: [createOpenCodeAdapter(dir, options), host.adapter],
      now: () => at(clock.min),
    });
    const { tracker } = track({ sessions });
    await passTo(12, tracker);
    expect(wait(tracker)?.on).toBe("user");
    const unlock = lockDatabase(path);
    clock.min = 13;
    await tracker.refresh();
    expect(wait(tracker)).toMatchObject({ on: "user", offer: null });
    clock.min = 14;
    unlock();
    await tracker.refresh();
    expect(wait(tracker)?.on).toBe("user");
  });

  test("count no session that only mentions the node", async () => {
    const mention = { node: "issue:43", matchType: "mention", min: 1 } as const;
    const { host, passTo } = await setup({
      autoMessage: true,
      sessions: { 1: { node: "issue:43", matchType: "thread", min: 2 }, 2: mention },
    });
    await passTo(63);
    await until(() => host.sent.length === 1, "the message");
    expect(host.sent[0]?.id).toBe(uuid(1));
  });

  test("do not go out when the activity of one provider is unknown", async () => {
    const { host, service, track, passTo, wait } = await setup({ autoMessage: true });
    const { tracker } = track({
      sessions: {
        activity: async (...args) => {
          const found = await service.activity(...args);
          return found && { ...found, failed: ["opencode"] };
        },
        lastEntry: (id) => service.lastEntry(id),
        strongMatches: (...args) => service.strongMatches(...args),
        hasRoom: (id) => service.hasRoom(id),
        send: (...args) => service.send(...args),
      },
    });
    await passTo(150, tracker);
    expect(wait(tracker)?.offer?.targets).toHaveLength(1);
    expect(host.sent).toEqual([]);
  });

  test("do not go to every agent after the host was suspended", async () => {
    const { host, clock, passTo, tracker, wait } = await setup({ autoMessage: true });
    await passTo(30);
    clock.min = 500;
    await tracker.refresh();
    await passTo(520);
    expect(wait()?.level).toBe("stuck");
    expect(host.sent).toEqual([]);
  });
});

describe("the same wait from another source", () => {
  const child = (min: number, summary: string, more: Draft = {}): Draft => ({ min, actor: "child:43", summary, ...more });
  const pending = (min: number): Draft => ({ min, patch: patch43({ ci: { state: "pending", head_sha: "a".repeat(40) } }) });
  const claim: GpuClaim = {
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
    expires_at: iso(1000),
  };
  interface Flow {
    drafts: Draft[];
    claims?: GpuClaim[];
    answer: (min: number) => Draft[];
    /** The claims from the answer on, and those after the restart. */
    answerClaims?: GpuClaim[];
    laterClaims?: GpuClaim[];
  }
  const flows: [string, Flow][] = [
    [
      "a: named, and then only the state of the checks",
      {
        drafts: [pending(1), child(2, "Pushed", { data: { waits_on: { kind: "ci" } } })],
        answer: (min) => [child(min, "Still waiting for CI")],
      },
    ],
    [
      "b: the text, and then the state of the checks",
      {
        drafts: [child(1, "PR #51 opened, waiting for CI")],
        answer: (min) => [child(min, "Still waiting for CI", { patch: pending(min).patch })],
      },
    ],
    [
      "c: named, and then a claim",
      {
        drafts: [child(1, "Rendering next", { data: { waits_on: { kind: "gpu" } } })],
        answer: (min) => [child(min, "Still waiting for the GPU")],
        answerClaims: [{ ...claim, acquired_at: iso(64) }],
      },
    ],
    [
      "c: a claim, and then named",
      {
        drafts: [],
        claims: [claim],
        answer: (min) => [child(min, "Asked again", { data: { waits_on: { kind: "gpu" } } })],
        answerClaims: [claim],
      },
    ],
    [
      "c: a claim, and the text only after the agent has said something else",
      {
        drafts: [],
        claims: [claim],
        answer: (min) => [child(min - 0.5, "Will look"), child(min, "Waiting for the GPU")],
        answerClaims: [claim],
      },
    ],
  ];

  for (const autoMessage of [true, false]) {
    test.each(flows)(`gets one message, ${autoMessage ? "automatic" : "manual"}, %s`, async (_name, flow) => {
      const { drafts, claims = [], answer, answerClaims = [], laterClaims = [] } = flow;
      const all = await setup({ autoMessage, drafts });
      const { host, clock, track, view, wait, add } = all;
      host.claims = claims;
      /** As fast as the time of the server may pass. */
      const passUntilStuck = async (tracker: WaitTracker) => {
        do {
          clock.min += 2;
          await tracker.refresh();
        } while (wait(tracker)?.level !== "stuck" && clock.min < 1000);
        // Also past the time in which a node is left alone after a message.
        for (let n = 0; n < 31; n += 1) {
          clock.min += 2;
          await tracker.refresh();
        }
      };

      let server = all;
      do {
        clock.min += 2;
        await server.tracker.refresh();
      } while (wait()?.level !== "stuck" && clock.min < 1000);
      const first = wait();
      if (!autoMessage) {
        expect(first?.offer?.targets).toHaveLength(1);
        expect(await server.tracker.nudge(EPIC, "issue:43", requestOf(first))).toHaveProperty("message");
      }
      await until(() => view().wait_messages[0]?.status === "delivered", "the message");

      clock.min += 1;
      host.claims = answerClaims;
      add(...answer(clock.min));
      await server.tracker.refresh();
      expect(wait()).toMatchObject({ id: first?.id, since: first?.since, level: "waiting" });

      const expectNone = async (tracker: WaitTracker) => {
        await passUntilStuck(tracker);
        const now = wait(tracker);
        expect(now).toMatchObject({ id: first?.id, since: first?.since, level: "stuck", offer: null });
        for (const waitId of new Set([now?.id ?? "", ...Array.from({ length: 6 }, (_, seq) => `event:${seq}`)])) {
          const request = { waitId, sessionId: view(tracker).wait_messages[0]?.session_id ?? "" };
          expect(await tracker.nudge(EPIC, "issue:43", request)).toHaveProperty("refusal");
        }
        await Bun.sleep(10);
        expect(host.sent).toHaveLength(1);
      };
      await expectNone(server.tracker);
      await server.tracker.stop();
      await server.service.stop();
      host.claims = laterClaims;
      server = { ...server, ...track() };
      await expectNone(server.tracker);
      expect(view(server.tracker).wait_messages).toHaveLength(1);
    }, 20_000);
  }
});

describe("a message of the user", () => {
  const stuck = async (options: Parameters<typeof setup>[0] = {}) => {
    const all = await setup({ now: 90, ...options });
    await all.tracker.refresh();
    return all;
  };

  test("is exactly the offered text, and the only one for this wait", async () => {
    const { tracker, host, wait, view, track } = await stuck();
    const offered = wait();
    const request = requestOf(offered);
    const result = await tracker.nudge(EPIC, "issue:43", request);
    expect(result).toMatchObject({
      message: { status: "queued", automatic: false, session_id: request.sessionId, sent_at: iso(90) },
    });
    await until(() => view().wait_messages[0]?.status === "delivered", "the delivery");
    // Kaiba wrote it, so it never claims to be the user.
    expect(host.sent).toEqual([{ id: uuid(1), text: withOrigin("automatic", offered?.offer?.text ?? "") }]);
    expect(wait()?.offer).toBeNull();
    const again = { refusal: "A message was already sent for this wait" };
    expect(await tracker.nudge(EPIC, "issue:43", request)).toEqual(again);
    expect(await track().tracker.nudge(EPIC, "issue:43", request)).toEqual(again);
    expect(host.sent).toHaveLength(1);
  });

  test("goes out once when two arrive at the same time", async () => {
    const { tracker, host, wait } = await stuck();
    const request = requestOf(wait());
    const results = await Promise.all([1, 2, 3].map(() => tracker.nudge(EPIC, "issue:43", request)));
    expect(results.filter((result) => result && "message" in result)).toHaveLength(1);
    await until(() => host.sent.length > 0, "the message");
    await Bun.sleep(20);
    expect(host.sent).toHaveLength(1);
  });

  test("counts when it fails, too", async () => {
    const { tracker, host, wait, view } = await stuck();
    host.send = () => Promise.reject(new Error("No quota"));
    const request = requestOf(wait());
    await tracker.nudge(EPIC, "issue:43", request);
    await until(() => view().wait_messages[0]?.status === "failed", "the failure");
    expect(await tracker.nudge(EPIC, "issue:43", request)).toHaveProperty("refusal");
  });

  test("needs the current wait of an existing node, and a stuck one", async () => {
    const { tracker, host, wait, add, clock } = await stuck();
    const request = requestOf(wait());
    expect(await tracker.nudge("example-app-77", "issue:43", request)).toBeNull();
    expect(await tracker.nudge(EPIC, "issue:99", request)).toBeNull();
    expect(await tracker.nudge(EPIC, "constructor", request)).toBeNull();
    const over = { refusal: "This wait is over" };
    expect(await tracker.nudge(EPIC, "issue:43", { ...request, waitId: "event:1" })).toEqual(over);
    // The node works, so it has no wait.
    expect(await tracker.nudge(EPIC, "issue:44", request)).toEqual(over);
    add({ min: 89, node: "issue:43" });
    expect(await tracker.nudge(EPIC, "issue:43", request)).toEqual({ refusal: "This agent is not stuck" });
    clock.min = 300;
    add({ min: 290, patch: patch43({ status: "merged" }) });
    expect(await tracker.nudge(EPIC, "issue:43", request)).toEqual(over);
    expect(host.sent).toEqual([]);
  });

  test("sees what the session did since the last reading", async () => {
    const { tracker, host, wait } = await stuck();
    const request = requestOf(wait());
    (host.sessions[1] as FakeSession).min = 89;
    expect(await tracker.nudge(EPIC, "issue:43", request)).toEqual({ refusal: "This agent is not stuck" });
    expect(host.sent).toEqual([]);
  });

  test("goes only to an offered session", async () => {
    const { tracker, service, host, wait, view } = await stuck({
      sessions: {
        1: { node: "issue:43", matchType: "thread", min: 2 },
        2: { node: "issue:43", matchType: "mention", min: 2 },
        3: { node: "issue:44", matchType: "thread", min: 2 },
        4: { node: "issue:43", matchType: "thread", min: 2, sendMode: "unsupported" },
      },
    });
    const { waitId } = requestOf(wait());
    expect(wait()?.offer?.targets).toHaveLength(1);
    const own = (await service.list(EPIC, "issue:43")) ?? [];
    const others = (await service.list(EPIC, "issue:44")) ?? [];
    const wrong = [...own.filter(({ title }) => title !== "Session 1"), ...others].map(({ id }) => id);
    expect(wrong).toHaveLength(3);
    for (const sessionId of [...wrong, "f".repeat(32)]) {
      expect(await tracker.nudge(EPIC, "issue:43", { waitId, sessionId })).toEqual({
        refusal: "This session cannot take the message",
      });
    }
    expect(host.sent).toEqual([]);
    expect(view().wait_messages).toEqual([]);
  });

  test("is withdrawn when the agent goes on while another process has the session", async () => {
    const { tracker, host, wait, view, add } = await stuck();
    host.held = true;
    const request = requestOf(wait());
    await tracker.nudge(EPIC, "issue:43", request);
    await Bun.sleep(20);
    expect(view().wait_messages).toMatchObject([{ status: "queued" }]);
    add({ min: 89, node: "issue:43" });
    await until(() => view().wait_messages[0]?.status === "stopped", "the withdrawal");
    host.held = false;
    await Bun.sleep(20);
    expect(host.sent).toEqual([]);
    expect(await tracker.nudge(EPIC, "issue:43", request)).toHaveProperty("refusal");
  });

  test("is withdrawn when the session worked just before it became free", async () => {
    const { tracker, host, wait, view } = await stuck();
    host.held = true;
    await tracker.nudge(EPIC, "issue:43", requestOf(wait()));
    // No reading of the loop sees this.
    (host.sessions[1] as FakeSession).min = 90;
    host.held = false;
    await until(() => view().wait_messages[0]?.status === "stopped", "the withdrawal");
    expect(host.sent).toEqual([]);
  });

  test("is withdrawn when the epic ends", async () => {
    const { tracker, host, wait, view, ingest } = await stuck();
    host.held = true;
    await tracker.nudge(EPIC, "issue:43", requestOf(wait()));
    ingest("closed");
    await until(() => view().wait_messages[0]?.status === "stopped", "the withdrawal");
    // The message stays visible, and the waits are gone.
    expect(view().waits).toEqual([]);
    expect(host.sent).toEqual([]);
  });

  test("fails at a restart when it was still open", async () => {
    const { tracker, service, host, wait, view, track } = await stuck();
    host.held = true;
    await tracker.nudge(EPIC, "issue:43", requestOf(wait()));
    await tracker.stop();
    await service.stop();
    const next = track().tracker;
    expect(view(next).wait_messages).toMatchObject([{ status: "failed", error: "Kaiba restarted" }]);
    host.held = false;
    await next.refresh();
    await Bun.sleep(20);
    expect(host.sent).toEqual([]);
  });

  test("nothing is sent after the stop", async () => {
    const { tracker, service, host, wait, view } = await stuck();
    const request = requestOf(wait());
    await tracker.stop();
    await service.stop();
    expect(await tracker.nudge(EPIC, "issue:43", request)).toHaveProperty("refusal");
    expect({ sent: host.sent, messages: view().wait_messages }).toEqual({ sent: [], messages: [] });
  });
});

describe("reading the host", () => {
  test("looks at no process unless an agent is stuck", async () => {
    const { host, passTo } = await setup();
    await passTo(61);
    expect(host.calls).not.toContain("sendMode");
    expect(host.calls).not.toContain("isHeld");
    await passTo(63);
    const probes = () => host.calls.filter((call) => call === "sendMode").length;
    expect(probes()).toBe(1);
    await passTo(66);
    expect(probes()).toBe(1);
  });

  test("a session that only mentions the node is no activity, gets no message and asks nobody", async () => {
    const { host, passTo, wait } = await setup({
      sessions: {
        1: { node: "issue:43", matchType: "mention", min: 9 },
        2: { node: "issue:43", matchType: "branch", min: 2 },
      },
    });
    host.lastText = "AskUserQuestion";
    await passTo(11);
    // The question is that of the other session.
    expect(wait()).toMatchObject({ on: "user", agents: 0 });
    expect(host.calls.filter((call) => call === "tail")).toHaveLength(1);

    delete host.sessions[2];
    (host.sessions[1] as FakeSession).min = 61;
    await passTo(61);
    expect(wait()).toMatchObject({ on: "unknown", last_activity_at: iso(1), level: "stuck", agents: 0, offer: { targets: [] } });
    expect(host.calls.filter((call) => call === "tail")).toHaveLength(1);
  });

  test("a last entry that cannot be read keeps the question, and is read again", async () => {
    const { host, passTo, wait } = await setup();
    host.lastText = "AskUserQuestion";
    await passTo(11);
    expect(wait()?.on).toBe("user");
    host.noTail = true;
    host.lastText = "Working";
    (host.sessions[1] as FakeSession).min = 12;
    await passTo(13);
    expect(wait()?.on).toBe("user");
    host.noTail = false;
    await passTo(14);
    expect(wait()?.on).toBe("unknown");
  });

  test("looks at the last entry only when a session has changed", async () => {
    const { host, passTo } = await setup();
    const tails = () => host.calls.filter((call) => call === "tail").length;
    await passTo(15);
    expect(tails()).toBe(1);
    (host.sessions[1] as FakeSession).min = 16;
    await passTo(20);
    expect(tails()).toBe(2);
  });

  test("reads only the nodes that can wait, one after the other", async () => {
    const { host, tracker } = await setup();
    let running = 0;
    let most = 0;
    host.onList = async () => {
      running += 1;
      most = Math.max(most, running);
      await Bun.sleep(5);
      running -= 1;
    };
    await Promise.all([tracker.refresh(), tracker.refresh(), tracker.refresh()]);
    expect(host.calls.filter((call) => call.startsWith("list"))).toEqual(["list issue:43", "list issue:44"]);
    expect(most).toBe(1);
  });

  test("the loop never overlaps, and its stop waits for the running reading", async () => {
    const { host, tracker } = await setup();
    let running = 0;
    let most = 0;
    host.onList = async () => {
      running += 1;
      most = Math.max(most, running);
      await Bun.sleep(12);
      running -= 1;
    };
    tracker.start();
    tracker.start();
    await until(() => host.calls.length > 4, "some readings");
    await tracker.stop();
    expect({ running, most }).toEqual({ running: 0, most: 1 });
    const { length } = host.calls;
    tracker.start();
    await Bun.sleep(30);
    expect(host.calls).toHaveLength(length);
  });

  test("a failing provider keeps its last reading, and the loop goes on", async () => {
    const { host, passTo, wait } = await setup();
    (host.sessions[1] as FakeSession).min = 11;
    await passTo(12);
    expect(wait()?.last_activity_at).toBe(iso(11));
    host.broken = true;
    await passTo(40);
    expect(wait()).toMatchObject({ last_activity_at: iso(11), level: "warning" });
    host.broken = false;
    (host.sessions[1] as FakeSession).min = 40;
    await passTo(41);
    expect(wait()?.last_activity_at).toBe(iso(40));
  });

  test("a session keeps its better match while the links to it cannot be read", async () => {
    const { host, service, track, passTo, wait } = await setup();
    host.lastText = "AskUserQuestion";
    let isBroken = false;
    const { tracker } = track({
      sessions: {
        activity: async (...args) => {
          const found = await service.activity(...args);
          if (!isBroken || !found) return found;
          const sessions = found.sessions.map((each) => ({ ...each, matchType: "mention" as const }));
          return { sessions, failed: ["codex"] };
        },
        lastEntry: (id) => service.lastEntry(id),
        strongMatches: (...args) => service.strongMatches(...args),
        hasRoom: (id) => service.hasRoom(id),
        send: (...args) => service.send(...args),
      },
    });
    await passTo(12, tracker);
    expect(wait(tracker)?.on).toBe("user");
    isBroken = true;
    (host.sessions[1] as FakeSession).min = 12;
    await passTo(13, tracker);
    expect(wait(tracker)).toMatchObject({ on: "user", agents: 1 });
  });

  test("an agent that asks the gate is never stuck, and gets no second message after that", async () => {
    const says = (min: number): Draft => ({ min, actor: "child:43", summary: "Waiting for the GPU" });
    const { host, clock, tracker, service, wait, view, passTo, track } = await setup({ autoMessage: true, drafts: [says(1)] });
    await passTo(62);
    await until(() => view().wait_messages[0]?.status === "delivered", "the message");
    const first = wait();
    expect(first).toMatchObject({ id: "event:2", level: "stuck" });
    const gate = (min: number): GateWait => ({
      v: 1,
      id: "a".repeat(32),
      owner: "child:43",
      epic_id: EPIC,
      resource: { kind: "gpu", type: "use", pool: "0000:01:00.0", target: "example-render", need_bytes: null },
      state: "waiting",
      reason: "in-use",
      blocked_by: [{ owner: "child:44", epic_id: EPIC }],
      deadlock: null,
      since: iso(63),
      asked_at: iso(min),
      expires_at: iso(min + 10),
    });
    host.claims = [
      {
        v: 1,
        type: "use",
        pool: "0000:01:00.0",
        target: "example-render",
        owner: "child:44",
        epic_id: EPIC,
        need_bytes: null,
        measured_bytes: null,
        acquired_at: iso(0),
        renewed_at: iso(0),
        expires_at: iso(1000),
      },
    ];
    for (let min = 64; min < 200; min += 5) {
      host.waits = [gate(min)];
      await passTo(min);
      expect(wait()).toMatchObject({ id: "event:2", target: "issue:44", level: "waiting", last_activity_at: iso(min) });
    }
    // Then it stops to ask.
    await tracker.stop();
    await service.stop();
    const next = track().tracker;
    for (clock.min = 210; clock.min < 400; clock.min += 5) await next.refresh();
    expect(wait(next)).toMatchObject({ id: "event:2", level: "stuck", offer: null });
    await Bun.sleep(10);
    expect(host.sent).toHaveLength(1);
  });

  test("the last activity does not go back when a session or a lease is gone", async () => {
    const lease = { min: 2, actor: "child:43", data: { waits_on: { kind: "lease", class: "emulators" } } } as const;
    const { host, clock, tracker, wait, passTo } = await setup({ drafts: [lease] });
    host.leases = [
      {
        class: "emulators",
        scope: null,
        slot: 0,
        owner: "child:44",
        epic_id: EPIC,
        acquired_at: iso(0),
        expires_at: iso(900),
        stale: false,
        source: "agent-world",
        device: null,
        need_bytes: null,
      },
    ];
    await passTo(100);
    expect(wait()?.last_activity_at).toBe(iso(100));
    host.leases = [];
    host.sessions = {};
    clock.min = 101;
    await tracker.refresh();
    expect(wait()).toMatchObject({ last_activity_at: iso(100), level: "waiting" });
  });
});

describe("changes", () => {
  test("are published only when something but the last activity is different", async () => {
    const { host, clock, tracker, passTo, published, add } = await setup();
    await tracker.refresh();
    expect(published).toEqual([EPIC]);
    (host.sessions[1] as FakeSession).min = 5;
    await passTo(19);
    expect(published).toHaveLength(1);
    // The other node has been quiet for 20 minutes.
    await passTo(20);
    expect(published).toHaveLength(2);
    add({ min: 20, patch: patch43({ status: "merged" }) });
    tracker.check(EPIC);
    tracker.check(EPIC);
    expect(published).toHaveLength(3);
    clock.min = 21;
    await tracker.refresh();
    expect(published).toHaveLength(3);
  });

  test("say when every agent of the epic was read once", async () => {
    const { host, tracker, view, published, add, ingest, track } = await setup({ now: 90 });
    expect(view().waits_ready).toBe(false);
    const seen: boolean[] = [];
    host.onList = async () => {
      seen.push(view().waits_ready);
    };
    await tracker.refresh();
    // Not after the first of the two agents.
    expect(seen.slice(0, 2)).toEqual([false, false]);
    expect(view().waits_ready).toBe(true);
    expect(published).toEqual([EPIC]);
    // An agent that starts later has nothing to forget.
    add({ min: 90, patch: { nodes: { "issue:45": { type: "issue", label: "Import", status: "running" } } } });
    expect(view().waits_ready).toBe(true);
    const next = track().tracker;
    expect(view(next).waits_ready).toBe(false);
    ingest("closed");
    expect(view(next).waits_ready).toBe(true);
  });

  describe("after a restart", () => {
    type Host = Awaited<ReturnType<typeof setup>>["host"];
    const breaks: [string, (host: Host, isBroken: boolean) => void][] = [
      ["its sessions", (host, isBroken) => void (host.broken = isBroken)],
      ["its last entry", (host, isBroken) => void (host.noTail = isBroken)],
    ];

    test.each(breaks)("no agent is stuck before %s could be read", async (_what, set) => {
      const { host, tracker, view, wait, clock, published } = await setup({ now: 90 });
      // It works, and only its session shows that.
      (host.sessions[1] as FakeSession).min = 89;
      set(host, true);
      for (let n = 0; n < 3; n += 1) {
        await tracker.refresh();
        expect(wait()).toMatchObject({ level: "waiting", offer: null });
        expect(view().waits_ready).toBe(false);
        clock.min += 0.5;
      }
      set(host, false);
      await tracker.refresh();
      expect(wait()).toMatchObject({ level: "waiting", last_activity_at: iso(89) });
      expect(view().waits_ready).toBe(true);
      expect(published.length).toBeGreaterThan(0);
      // One complete reading is enough: the next failure keeps it.
      set(host, true);
      clock.min += 0.5;
      await tracker.refresh();
      expect(view().waits_ready).toBe(true);
    });

    test.each(["readLeases", "readWaits"])("no agent is stuck before %s has worked once", async (name) => {
      const drafts: Draft[] = [{ min: 1, actor: "child:43", summary: "Waiting for an emulator" }];
      const { track, view, wait } = await setup({ now: 90, drafts });
      let isBroken = true;
      const read = () => (isBroken ? Promise.reject(new Error("No access")) : Promise.resolve([]));
      const { tracker } = track({ [name]: read });
      await tracker.refresh();
      expect([view(tracker).waits_ready, wait(tracker)?.level]).toEqual([false, "waiting"]);
      isBroken = false;
      await tracker.refresh();
      expect([view(tracker).waits_ready, wait(tracker)?.level]).toEqual([true, "stuck"]);
    });

    test("a stuck agent shows up as stuck with the first complete reading", async () => {
      const { host, tracker, view, wait } = await setup({ now: 90 });
      const before = view().waits_ready;
      host.broken = true;
      await tracker.refresh();
      expect([before, view().waits_ready, wait()?.level]).toEqual([false, false, "waiting"]);
      host.broken = false;
      await tracker.refresh();
      expect(view().waits_ready).toBe(true);
      expect(wait()).toMatchObject({ id: "event:2", level: "stuck" });
    });

    test.each(breaks)("%s that never can be read hide a stuck agent only for a while", async (_what, set) => {
      const { host, tracker, view, wait, clock } = await setup({ now: 90, autoMessage: true });
      set(host, true);
      let tries = 0;
      do {
        expect(wait()?.level).toBe("waiting");
        await tracker.refresh();
        clock.min += 0.5;
        tries += 1;
      } while (!view().waits_ready && tries < 100);
      expect(tries).toBe(10);
      expect(wait()?.level).toBe("stuck");
      for (let n = 0; n < 150; n += 1) {
        clock.min += 1;
        await tracker.refresh();
      }
      // Nothing goes out by itself on such a base.
      expect(host.sent).toEqual([]);
    });
  });

  test("are published when nothing but the end of the first reading is new", async () => {
    const { tracker, published, view } = await setup({ drafts: [], sessions: {}, now: 5 });
    expect(view()).toMatchObject({ waits: [], waits_ready: false });
    await tracker.refresh();
    expect(view()).toMatchObject({ waits: [], waits_ready: true });
    expect(published).toEqual([EPIC]);
    await tracker.refresh();
    expect(published).toHaveLength(1);
  });

  test("go by the observed status, not by that of the log", async () => {
    const { track, view } = await setup();
    const observe = (state: EpicState): EpicState => ({
      ...state,
      nodes: Object.fromEntries(Object.entries(state.nodes).map(([id, node]) => [id, { ...node, status: "merged" }])),
    });
    expect(view().waits).not.toEqual([]);
    expect(view(track({ observe }).tracker).waits).toEqual([]);
  });

  test("the list of epics counts raised levels", async () => {
    const { db, tracker, passTo } = await setup();
    const counts = () => db.listEpics((state) => ({ waits: tracker.counts(state) }))[0]?.waits;
    await passTo(15);
    expect(counts()).toEqual({ warning: 0, stuck: 0, quiet_since: null });
    // `issue:44` has been quiet from the start.
    await passTo(61);
    expect(counts()).toEqual({ warning: 1, stuck: 1, quiet_since: iso(0) });
  });
});
