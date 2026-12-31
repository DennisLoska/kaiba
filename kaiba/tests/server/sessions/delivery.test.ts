import { describe, expect, test } from "bun:test";
import type { SessionAdapter } from "../../../server/sessions/adapter.ts";
import { NotReadyError, SendError } from "../../../server/sessions/adapter.ts";
import { DeliveryQueue, MAX_QUEUED } from "../../../server/sessions/delivery.ts";
import type { SendMode } from "../../../src/shared/sessions.ts";
import { until } from "./helpers.ts";

function makeAdapter() {
  const state = {
    sendMode: "when-idle" as SendMode,
    held: false as boolean | null,
    sent: [] as string[],
    send: async (_text: string, _signal: AbortSignal): Promise<void> => {},
  };
  const adapter: SessionAdapter = {
    provider: "codex",
    list: async () => [],
    tail: async () => null,
    sendMode: async () => ({ sendMode: state.sendMode, sendReason: "because" }),
    isHeld: async () => state.held,
    async send(_id, text, signal) {
      state.sent.push(text);
      await state.send(text, signal);
    },
  };
  return { adapter, state };
}

const statuses = (queue: DeliveryQueue) => queue.list("a").map(({ status }) => status);

describe("DeliveryQueue", () => {
  test("keeps messages in order until no process holds the session", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 10 });
    state.held = true;
    expect(queue.add("a", adapter, "s", "one")).toMatchObject({ status: "queued", error: null });
    queue.add("a", adapter, "s", "two");
    await Bun.sleep(50);
    expect(state.sent).toEqual([]);
    // Unknown is not free.
    state.held = null;
    await Bun.sleep(50);
    expect(state.sent).toEqual([]);
    expect(statuses(queue)).toEqual(["queued", "queued"]);
    state.held = false;
    await until(() => statuses(queue).every((status) => status === "delivered"), "both delivered");
    expect(state.sent).toEqual(["one", "two"]);
    await queue.stop();
  });

  test("resumes a session only once at a time", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    let finish = () => {};
    state.send = () => new Promise((resolve) => (finish = resolve));
    queue.add("a", adapter, "s", "one");
    queue.add("a", adapter, "s", "two");
    await until(() => state.sent.length === 1, "the first turn");
    await Bun.sleep(40);
    expect(state.sent).toEqual(["one"]);
    expect(statuses(queue)).toEqual(["sending", "queued"]);
    finish();
    await until(() => state.sent.length === 2, "the second turn");
    finish();
    await until(() => statuses(queue)[1] === "delivered", "the second delivery");
    await queue.stop();
  });

  test("a live session gets the message although it is held", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue();
    Object.assign(state, { sendMode: "live", held: true });
    queue.add("a", adapter, "s", "one");
    await until(() => statuses(queue)[0] === "delivered", "the delivery");
    await queue.stop();
  });

  test("reports a failure and goes on with the next message", async () => {
    const { adapter, state } = makeAdapter();
    let now = 0;
    const queue = new DeliveryQueue({ retryMs: 5, now: () => now });
    state.send = async (text) => {
      if (text === "one") throw new SendError("No quota");
    };
    queue.add("a", adapter, "s", "one");
    queue.add("a", adapter, "s", "two");
    await until(() => statuses(queue)[1] === "delivered", "the second delivery");
    expect(queue.list("a")[0]).toMatchObject({ status: "failed", error: "No quota" });
    state.sendMode = "unsupported";
    queue.add("a", adapter, "s", "three");
    await Bun.sleep(30);
    expect(statuses(queue)[2]).toBe("queued");
    now = 61_000;
    await until(() => statuses(queue)[2] === "failed", "the third failure");
    expect(queue.list("a")[2]?.error).toBe("because");
    expect(state.sent).toEqual(["one", "two"]);
    await queue.stop();
  });

  test("a short problem does not lose a message", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.sendMode = "unsupported";
    queue.add("a", adapter, "s", "one");
    queue.add("a", adapter, "s", "two");
    await Bun.sleep(30);
    expect(statuses(queue)).toEqual(["queued", "queued"]);
    let failures = 2;
    state.send = async () => {
      if (failures-- > 0) throw new NotReadyError("The database is busy");
    };
    state.sendMode = "when-idle";
    await until(() => statuses(queue).every((status) => status === "delivered"), "both delivered");
    expect(state.sent).toEqual(["one", "one", "one", "two"]);
    await queue.stop();
  });

  test("gives up after half a day and has a limit", async () => {
    const { adapter, state } = makeAdapter();
    let now = 0;
    const queue = new DeliveryQueue({ retryMs: 5, now: () => now });
    state.held = true;
    for (let n = 0; n < MAX_QUEUED; n += 1) expect(queue.add("a", adapter, "s", `${n}`)).not.toBeNull();
    expect(queue.add("a", adapter, "s", "more")).toBeNull();
    now = 13 * 60 * 60 * 1000;
    await until(() => statuses(queue).every((status) => status === "failed"), "all failed");
    expect(state.sent).toEqual([]);
    await queue.stop();
  });

  test("stop ends the running turn and drops the rest", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue();
    state.send = (_text, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new SendError("Kaiba stopped")));
      });
    queue.add("a", adapter, "s", "one");
    queue.add("a", adapter, "s", "two");
    await until(() => state.sent.length === 1, "the turn");
    await queue.stop();
    expect(statuses(queue)).toEqual(["failed", "queued"]);
    expect(queue.add("a", adapter, "s", "three")).toBeNull();
  });
});
