import { describe, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { KaibaDb } from "../../../server/db.ts";
import type { MatchedSession, NodeQuery, SessionAdapter, SessionTail } from "../../../server/sessions/adapter.ts";
import { createOpenCodeAdapter } from "../../../server/sessions/opencode.ts";
import { SessionService } from "../../../server/sessions/service.ts";
import { T3Reader } from "../../../server/sessions/t3-reader.ts";
import { createT3CodeAdapter, type T3CodeAdapter } from "../../../server/sessions/t3code.ts";
import type { EpicState } from "../../../src/shared/contracts.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";
import {
  lockDatabase,
  makeHost,
  makeTempDir,
  OPENCODE_SCHEMA,
  sessionRecord,
  uuid,
  writeDatabase,
} from "./helpers.ts";
import { T3Database } from "./t3-database.ts";

const dbOf = (state: EpicState, source_dir = "/epic") =>
  ({
    getEpicMeta: () => ({ state, source_dir, last_seq: 1 }),
    getEpicDetail: () => ({ handoffs: [] }),
  }) as unknown as KaibaDb;

test("a linked thread on a shared branch does not match every session on it", async () => {
  const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
  state.epic.default_branch = "trunk";
  const queries: NodeQuery[] = [];
  const t3: T3CodeAdapter = {
    provider: "t3code",
    resolveThreads: async () => ({
      sessions: ["codex:a"],
      worktrees: ["/tree"],
      branches: ["trunk", "main", "HEAD", "feat/store"],
    }),
    list: async (node) => {
      queries.push(node);
      return [];
    },
    tail: async () => null,
    isHeld: async () => null,
    sendMode: async () => ({ sendMode: "live", sendReason: null }),
    send: async () => {},
  };
  const service = new SessionService({ db: dbOf(state), adapters: [t3], t3 });
  expect(await service.list("example-app-42", "issue:43")).toEqual([]);
  expect(queries[0]).toMatchObject({ issue: "43", worktrees: ["/tree"] });
  expect([...(queries[0]?.branches ?? [])]).toEqual(["feat/store"]);
  expect([...(queries[0]?.threadSessions ?? [])]).toEqual(["codex:a"]);
});

test("a T3 Code thread says where to stop it, also while Kaiba sends nothing", async () => {
  const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
  const t3 = createT3CodeAdapter("/no-such-folder", { env: {}, procDir: "/no-such-folder" });
  const thread: MatchedSession = { ...sessionRecord(), matchType: "thread" };
  const service = new SessionService({ db: dbOf(state), adapters: [{ ...t3, list: async () => [thread] }] });
  const [session] = (await service.list("example-app-42", "issue:43")) ?? [];
  expect(session?.held).toBeNull();
  expect((await service.state(session?.id ?? ""))?.interrupt).toEqual({
    deliveryId: null,
    reason: "T3 Code runs this turn. Stop it there.",
  });
});

test("the places of a session are those of every node that it is an agent of", async () => {
  const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
  const matchOf: Record<string, MatchedSession["matchType"]> = { "issue:43": "thread", "issue:44": "branch", "issue:45": "mention" };
  const adapter = {
    provider: "codex",
    list: async ({ nodeId }: NodeQuery) => [{ ...sessionRecord({ cwd: "/repo" }), matchType: matchOf[nodeId] ?? "mention" }],
    isHeld: async () => null,
    sendMode: async () => ({ sendMode: "live", sendReason: null }),
  } as unknown as SessionAdapter;
  const service = new SessionService({ db: dbOf(state), adapters: [adapter] });
  const ids = new Set<string | undefined>();
  for (const node of ["issue:43", "issue:44", "issue:45", "issue:43"]) ids.add((await service.list("example-app-42", node))?.[0]?.id);
  expect(ids.size).toBe(1);
  const places = service.places([...ids][0] ?? "");
  expect(places?.sessions).toEqual([{ provider: "codex", nativeId: uuid(1), cwd: "/repo" }]);
  expect(places?.nodes.map(({ issue }) => issue).sort()).toEqual(["43", "44"]);
  expect(service.allPlaces()).toEqual([places!]);
  expect(service.places("unknown")).toBeNull();
});

describe("what the waits need", () => {
  const record = (n: number, matchType: MatchedSession["matchType"], updatedMs: number): MatchedSession => ({
    ...sessionRecord({ nativeId: uuid(n), updatedMs }),
    matchType,
  });

  async function setup(adapters: Partial<SessionAdapter>[]) {
    const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
    const probes: string[] = [];
    const service = new SessionService({
      db: dbOf(state),
      adapters: adapters.map((adapter) => ({
        provider: "codex",
        list: async () => [],
        tail: async () => null,
        sendMode: async (id) => {
          probes.push(id);
          return { sendMode: "when-idle", sendReason: null };
        },
        isHeld: async (id) => {
          probes.push(id);
          return false;
        },
        send: async () => {},
        ...adapter,
      })),
    });
    return { service, probes };
  }

  test("activity reads no process, and asks for no mention", async () => {
    const queries: NodeQuery[] = [];
    const { service, probes } = await setup([
      {
        list: async (query) => {
          queries.push(query);
          return [record(1, "branch", 5), record(2, "mention", 9), record(3, "thread", Number.NaN)];
        },
      },
    ]);
    const found = await service.activity("example-app-42", "issue:43");
    expect(found?.sessions.map(({ matchType, updatedMs }) => [matchType, updatedMs])).toEqual([
      ["branch", 5],
    ]);
    expect(found?.failed).toEqual([]);
    expect(probes).toEqual([]);
    expect(queries[0]?.mentionsSinceMs).toBe(Number.POSITIVE_INFINITY);
    expect(await service.activity("example-app-42", "issue:99")).toBeNull();
  });

  test("one provider that fails does not hide the others", async () => {
    const { service } = await setup([
      { list: async () => Promise.reject(new Error("broken")) },
      { provider: "opencode", list: async () => [record(1, "thread", 5)] },
    ]);
    const found = await service.activity("example-app-42", "issue:43");
    expect(found).toMatchObject({ failed: ["codex"], sessions: [{ provider: "opencode" }] });
  });

  test("strong matches have the same order as the list, and no mention", async () => {
    const { service } = await setup([
      { list: async () => [record(1, "mention", 9), record(2, "branch", 9), record(3, "thread", 1)] },
    ]);
    const strong = await service.strongMatches("example-app-42", "issue:43");
    expect(strong?.sessions.map(({ matchType }) => matchType)).toEqual(["thread", "branch"]);
    expect(service.has(strong?.sessions[0]?.id ?? "")).toBe(true);
  });

  test("the last entry asks the adapter for little", async () => {
    const asked: unknown[] = [];
    const entry = { id: "7", role: "tool", text: "question", truncated: false, ts: null } as const;
    const { service } = await setup([
      {
        list: async () => [record(1, "thread", 5)],
        tail: async (...args) => {
          asked.push(args);
          return { entries: [{ ...entry, id: "6" }, entry], reset: true, cursor: null };
        },
      },
    ]);
    const found = await service.activity("example-app-42", "issue:43");
    expect(await service.lastEntry(found?.sessions[0]?.id ?? "")).toEqual(entry);
    expect(asked).toEqual([[uuid(1), null, true]]);
  });

  test("a transcript that cannot be read is no empty one", async () => {
    const answer: { tail: SessionTail | null } = { tail: { entries: [], reset: true, cursor: null } };
    const { service } = await setup([{ list: async () => [record(1, "thread", 5)], tail: async () => answer.tail }]);
    const found = await service.activity("example-app-42", "issue:43");
    const id = found?.sessions[0]?.id ?? "";
    expect(await service.lastEntry(id)).toBeNull();
    answer.tail = null;
    expect(service.lastEntry(id)).rejects.toThrow("cannot be read");
  });
});

describe("what cannot be read is not missing", () => {
  const EPIC = "example-app-42";
  const NODE = "issue:43";
  const T3_TTL_MS = 1_000;

  /** Real adapters for OpenCode and T3 Code, and a Codex with one session. */
  async function setup() {
    const root = await makeTempDir();
    const host = await makeHost(root);
    const repo = join(root, "repo");
    const source = join(repo, ".git", "info", "epics", EPIC);
    await mkdir(join(root, "opencode"));
    await mkdir(join(root, "t3"));
    const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
    const thread = "0123456789abcdef";
    Object.assign(state.nodes[NODE] ?? {}, { thread: { url: `t3-thread://v2/here/${thread}`, status: "running" } });
    const openCode = join(root, "opencode", "opencode.db");
    writeDatabase(openCode, OPENCODE_SCHEMA, [
      ["INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?)", thread, null, repo, "Store", Date.now(), 10, 20],
    ]);
    const t3Path = join(root, "t3", "statev2.sqlite");
    new T3Database(join(root, "t3")).close();
    const codex: SessionAdapter = {
      provider: "codex",
      list: async () => [{ ...sessionRecord({ updatedMs: 5 }), matchType: "branch" }],
      tail: async () => null,
      sendMode: async () => ({ sendMode: "when-idle", sendReason: null }),
      isHeld: async () => false,
      send: async () => {},
    };
    const git = async (script: string) => {
      await writeFile(join(host.bin, "git"), `#!/bin/sh\n${script}\n`);
      await chmod(join(host.bin, "git"), 0o755);
    };
    await git("exit 0");
    const clock = { now: 1_000 };
    const reader = new T3Reader(join(root, "t3"), { now: () => clock.now, ttlMs: T3_TTL_MS });
    const t3 = createT3CodeAdapter(join(root, "t3"), host.options, reader);
    const service = new SessionService({
      db: dbOf(state, source),
      adapters: [codex, createOpenCodeAdapter(join(root, "opencode"), host.options), t3],
      t3,
      env: host.options.env,
      gitTimeoutMs: 300,
      now: () => clock.now,
    });
    const failed = async () => (await service.activity(EPIC, NODE))?.failed;
    const providers = async () =>
      (await service.activity(EPIC, NODE))?.sessions.map(({ provider }) => provider);
    return { service, openCode, t3Path, git, clock, failed, providers };
  }

  test("a locked database fails only its own provider", async () => {
    const { service, openCode, failed, providers } = await setup();
    expect([await failed(), await providers()]).toEqual([[], ["codex", "opencode"]]);
    expect(await service.strongMatches(EPIC, NODE)).toMatchObject({ isComplete: true });
    const unlock = lockDatabase(openCode);
    expect([await failed(), await providers()]).toEqual([["opencode"], ["codex"]]);
    const strong = await service.strongMatches(EPIC, NODE);
    expect(strong).toMatchObject({ isComplete: false, sessions: [{ provider: "codex" }] });
    // The page still gets the others.
    expect((await service.list(EPIC, NODE))?.map(({ provider }) => provider)).toEqual(["codex"]);
    unlock();
    expect(await failed()).toEqual([]);
  });

  test("without the links of T3 Code, nobody knows the sessions of a thread", async () => {
    const { service, t3Path, clock, failed, providers } = await setup();
    const unlock = lockDatabase(t3Path);
    expect(await failed()).toEqual(["codex", "opencode", "t3code"]);
    expect(await providers()).toEqual(["codex", "opencode"]);
    expect(await service.strongMatches(EPIC, NODE)).toMatchObject({ isComplete: false });
    unlock();
    clock.now += T3_TTL_MS;
    expect(await failed()).toEqual([]);
  });

  test("a slow Git fails everything, and its answer is not kept", async () => {
    const { service, git, clock, failed } = await setup();
    await git("exec /bin/sleep 30");
    expect(await failed()).toEqual(["codex", "opencode", "t3code"]);
    expect(await service.strongMatches(EPIC, NODE)).toMatchObject({ isComplete: false });
    expect(await service.list(EPIC, NODE)).toHaveLength(2);
    await git("exit 0");
    expect(await failed()).toEqual([]);
    // A real answer is kept for some minutes.
    await git("exit 1");
    expect(await failed()).toEqual([]);
    clock.now += 5 * 60_000;
    expect(await failed()).toEqual(["codex", "opencode", "t3code"]);
  });

  test("the page gets the other sessions when a provider fails as a whole", async () => {
    const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
    const good = createT3CodeAdapter("/no-such-folder", { env: {}, procDir: "/no-such-folder" });
    const thread: MatchedSession = { ...sessionRecord(), matchType: "thread" };
    const service = new SessionService({
      db: dbOf(state),
      adapters: [
        { ...good, provider: "codex", list: () => Promise.reject(new Error("broken")) },
        { ...good, list: async () => [thread] },
      ],
    });
    expect(await service.list(EPIC, NODE)).toHaveLength(1);
    expect(await service.strongMatches(EPIC, NODE)).toMatchObject({ isComplete: false });
  });
});
