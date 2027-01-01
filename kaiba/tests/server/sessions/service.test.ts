import { expect, test } from "bun:test";
import type { KaibaDb } from "../../../server/db.ts";
import type { MatchedSession, NodeQuery } from "../../../server/sessions/adapter.ts";
import { SessionService } from "../../../server/sessions/service.ts";
import { createT3CodeAdapter, type T3CodeAdapter } from "../../../server/sessions/t3code.ts";
import type { EpicState } from "../../../src/shared/contracts.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";
import { sessionRecord } from "./helpers.ts";

const dbOf = (state: EpicState) =>
  ({
    getEpicMeta: () => ({ state, source_dir: "/epic", last_seq: 1 }),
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
