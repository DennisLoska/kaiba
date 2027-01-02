import { afterEach, beforeEach, describe, expect, type Mock, spyOn, test } from "bun:test";
import { withOrigin } from "../../../src/shared/origin.ts";
import { agentOf, createMessageStore } from "../../../server/ai/messages.ts";
import type { DeliveryWatch } from "../../../server/sessions/delivery.ts";
import type { EpicState } from "../../../src/shared/contracts.ts";
import { type AgentSession, MAX_MESSAGE_CHARS, type SessionDelivery } from "../../../src/shared/sessions.ts";

const EPIC = "example-app-42";
const SECRET = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");
const session = (id: string, extra: Partial<AgentSession> = {}): AgentSession => ({
  id,
  provider: "t3code",
  title: `Agent ${id}`,
  role: null,
  matchType: "thread",
  branch: null,
  updatedAt: "2026-01-05T10:00:00.000Z",
  held: null,
  sendMode: "live",
  sendReason: null,
  ...extra,
});

let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());

/** A store whose agents and clock a test can change. `sent` is what reached the queue. */
function setUp(initial: AgentSession[] = [session("a")]) {
  const world = {
    sessions: initial,
    isComplete: true,
    hasRoom: true,
    now: Date.parse("2026-01-05T12:00:00.000Z"),
    failure: null as Error | null,
    /** Without it, the agents are read at once. */
    gate: null as Promise<void> | null,
  };
  const sent: { id: string; text: string; report: (status: SessionDelivery["status"], error?: string) => void }[] = [];
  const state = {
    epic: { title: `Offline ${SECRET}` },
    nodes: { "issue:43": { type: "issue", label: `Store ${SECRET}`, status: "running" } },
  } as unknown as EpicState;
  const store = createMessageStore({
    db: { getEpicDetail: () => ({ state, hazards: [], handoffs: [], has_summary: false }) },
    sessions: {
      async strongMatches() {
        await world.gate;
        if (world.failure) throw world.failure;
        return { sessions: world.sessions, isComplete: world.isComplete };
      },
      send(id: string, text: string, watch?: DeliveryWatch) {
        if (!world.hasRoom) return null;
        const delivery: SessionDelivery = { id: "d", status: "queued", createdAt: "", error: null };
        sent.push({ id, text, report: (status, error) => watch?.onChange?.({ ...delivery, status, error: error ?? null }) });
        return delivery;
      },
    },
    now: () => world.now,
  });
  const propose = async (text: unknown = "Rebase on main", needsClick: string | null = null) => {
    const result = await store.propose({ epicId: EPIC, nodeId: "issue:43", text, needsClick });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  return { world, sent, store, propose };
}

describe("a prepared message", () => {
  test("names the node, the session and the exact text, and sends nothing", async () => {
    const { propose, sent, store } = setUp();
    const message = await propose(" \n Rebase on main\n\tand push \n");
    expect(message).toEqual({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      epicId: EPIC,
      epicTitle: "Offline [redacted]",
      nodeId: "issue:43",
      nodeLabel: "Store [redacted]",
      session: { id: "a", provider: "t3code", title: "Agent a" },
      text: "Rebase on main\n\tand push",
      state: "pending",
      expiresAt: "2026-01-05T12:10:00.000Z",
      needsClick: null,
    });
    expect(store.get(message.id)).toEqual(message);
    expect(sent).toEqual([]);
  });

  test("is refused when nobody could read it or take it", async () => {
    for (const text of [null, 1, "", "  ", "a\u202eb", "a\u200bb", "x".repeat(MAX_MESSAGE_CHARS + 1)]) {
      await expect(setUp().propose(text)).rejects.toThrow("The text");
    }
    await expect(setUp([]).propose()).rejects.toThrow("knows no agent");
    const silent = setUp([session("a", { sendMode: "unsupported", sendReason: "Its folder is gone" })]);
    await expect(silent.propose()).rejects.toThrow("takes no messages: Its folder is gone");
    const unread = setUp([]);
    unread.world.isComplete = false;
    await expect(unread.propose()).rejects.toThrow("cannot read all agents");
  });

  test("goes out once, with the text that is stored, and then has the state of its delivery", async () => {
    const { propose, sent, store } = setUp();
    const { id } = await propose();
    const answers = await Promise.all([store.confirm(id), store.confirm(id)]);
    expect(answers.map(({ status }) => status)).toEqual([200, 409]);
    expect(sent.map(({ id, text }) => [id, text])).toEqual([["a", withOrigin("assistant", "Rebase on main")]]);
    expect(store.get(id)?.state).toBe("queued");
    sent[0]?.report("sending");
    expect(store.get(id)?.state).toBe("sending");
    sent[0]?.report("delivered");
    expect(store.get(id)?.state).toBe("delivered");
    expect((await store.confirm(id)).status).toBe(409);
    expect(store.dismiss(id).status).toBe(409);
    expect(sent).toHaveLength(1);
  });

  test("says why its delivery failed", async () => {
    const { propose, sent, store } = setUp();
    const { id } = await propose();
    await store.confirm(id);
    sent[0]?.report("failed", "The agent did not answer");
    expect(store.get(id)).toMatchObject({ state: "failed", error: "The agent did not answer" });
  });

  test("ends after ten minutes, and with a dismissal", async () => {
    const { propose, sent, store, world } = setUp();
    const late = await propose();
    world.now += 10 * 60_000 - 1;
    expect(store.get(late.id)?.state).toBe("pending");
    const other = await propose();
    world.now += 1;
    expect(await store.confirm(late.id)).toMatchObject({ status: 409, error: expect.stringContaining("expired") });
    expect(store.dismiss(other.id)).toMatchObject({ status: 200, message: { state: "dismissed" } });
    expect((await store.confirm(other.id)).status).toBe(409);
    expect((await store.confirm("f".repeat(32))).status).toBe(404);
    expect(store.dismiss("f".repeat(32)).status).toBe(404);
    expect(sent).toEqual([]);
  });

  test("is refused for good when the node has another agent by then", async () => {
    for (const next of [[session("b"), session("a")], [session("a", { matchType: "worktree" }), session("b")].reverse(), []]) {
      const { propose, sent, store, world } = setUp();
      const { id } = await propose();
      world.sessions = next;
      expect(await store.confirm(id)).toMatchObject({ status: 409, error: expect.stringContaining("has changed") });
      expect(store.get(id)).toMatchObject({ state: "failed", error: expect.stringContaining("has changed") });
      world.sessions = [session("a")];
      expect((await store.confirm(id)).status).toBe(409);
      expect(sent).toEqual([]);
    }
  });

  test("still waits when it could not be sent for a while", async () => {
    const { propose, sent, store, world } = setUp();
    const { id } = await propose();
    const refuse = async (status: number, error: string) => {
      expect(await store.confirm(id)).toMatchObject({ status, error: expect.stringContaining(error) });
      expect(store.get(id)?.state).toBe("pending");
    };
    world.failure = new Error("locked");
    await refuse(409, "cannot read all agents");
    world.failure = null;
    Object.assign(world, { isComplete: false, sessions: [] });
    await refuse(409, "cannot read all agents");
    Object.assign(world, { isComplete: true, sessions: [session("a", { sendMode: "unsupported" })] });
    await refuse(409, "takes no messages");
    Object.assign(world, { sessions: [session("a")], hasRoom: false });
    await refuse(429, "Too many");
    world.hasRoom = true;
    // What is missing belongs to somebody else, as its own agent is still the strongest one.
    world.isComplete = false;
    expect((await store.confirm(id)).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test("cannot be dismissed while it is being sent", async () => {
    const { propose, sent, store, world } = setUp();
    const { id } = await propose();
    const { promise, resolve } = Promise.withResolvers<void>();
    world.gate = promise;
    const confirmed = store.confirm(id);
    expect(store.dismiss(id).status).toBe(409);
    resolve();
    expect((await confirmed).status).toBe(200);
    expect(sent).toHaveLength(1);
  });

  test("keeps the latest ones, and each that is on its way", async () => {
    const { propose, sent, store } = setUp();
    const first = await propose();
    await store.confirm(first.id);
    const ids: string[] = [];
    for (let n = 0; n < 101; n += 1) ids.push((await propose()).id);
    expect(store.get(ids[0] ?? "")).toBeNull();
    expect(store.get(ids[1] ?? "")?.state).toBe("pending");
    for (const id of ids.slice(1)) store.dismiss(id);
    expect(store.get(ids[1] ?? "")).toBeNull();
    expect(store.get(ids.at(-1) ?? "")?.state).toBe("dismissed");
    expect(store.get(first.id)?.state).toBe("queued");
    sent[0]?.report("delivered");
    expect(store.get(first.id)?.state).toBe("delivered");
  });
});

test("the agent of a node is the strongest match, and never a weaker one instead", () => {
  const silent = { sendMode: "unsupported" } as const;
  expect(agentOf([])).toBeNull();
  expect(agentOf([session("a"), session("b")])?.id).toBe("a");
  expect(agentOf([session("a", silent), session("b")])?.id).toBe("b");
  expect(agentOf([session("a", silent), session("b", { matchType: "worktree" })])?.id).toBe("a");
});

test("several equal agents without a thread need a look at the card", async () => {
  const worktree = (id: string) => session(id, { matchType: "worktree" });
  expect((await setUp([worktree("a")]).propose()).needsClick).toBeNull();
  expect((await setUp([worktree("a"), worktree("b")]).propose()).needsClick).toContain("Several agents");
  expect((await setUp([session("a"), worktree("b"), worktree("c")]).propose()).needsClick).toBeNull();
  expect((await setUp().propose("Go on", "A reason")).needsClick).toBe("A reason");
  // The thread of the node can be among what could not be read.
  const unread = setUp([worktree("reviewer")]);
  unread.world.isComplete = false;
  expect((await unread.propose()).needsClick).toContain("can be the wrong one");
  unread.world.sessions = [session("a")];
  expect((await unread.propose()).needsClick).toBeNull();
});
