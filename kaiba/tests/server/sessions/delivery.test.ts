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
    expect(queue.list("a")[0]?.error).toBe("Kaiba stopped");
    expect(queue.add("a", adapter, "s", "three")).toBeNull();
  });

  test("withdraws a waiting message while a process holds the session", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.held = true;
    const one = queue.add("a", adapter, "s", "one");
    queue.add("a", adapter, "s", "two");
    expect(queue.interrupt("a", one?.id ?? "")).toMatchObject({ delivery: { status: "stopped" } });
    state.held = false;
    await until(() => statuses(queue)[1] === "delivered", "the other message");
    expect(state.sent).toEqual(["two"]);
    expect(statuses(queue)).toEqual(["stopped", "delivered"]);
    await queue.stop();
  });

  test("withdraws during the check of holding, and never sends", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    let asked = 0;
    let answer: (held: boolean | null) => void = () => {};
    adapter.isHeld = () => {
      asked += 1;
      return new Promise((resolve) => (answer = resolve));
    };
    const one = queue.add("a", adapter, "s", "one");
    await until(() => asked === 1, "the check");
    expect(queue.interrupt("a", one?.id ?? "")).toMatchObject({ delivery: { status: "stopped" } });
    answer(false);
    await Bun.sleep(30);
    expect(state.sent).toEqual([]);
    expect(statuses(queue)).toEqual(["stopped"]);
    await queue.stop();
  });

  test("withdraws during the check of the send mode, and stays stopped and never failed", async () => {
    const { adapter, state } = makeAdapter();
    let now = 0;
    const queue = new DeliveryQueue({ retryMs: 5, now: () => now });
    let asked = 0;
    let answer: (support: { sendMode: SendMode; sendReason: string | null }) => void = () => {};
    adapter.sendMode = () => {
      asked += 1;
      return new Promise((resolve) => (answer = resolve));
    };
    const one = queue.add("a", adapter, "s", "one");
    await until(() => asked === 1, "the first check");
    answer({ sendMode: "unsupported", sendReason: "because" });
    await until(() => asked === 2, "the second check");
    // By now the problem has lasted so long that it would fail the message.
    now = 2 * 60 * 1000;
    expect(queue.interrupt("a", one?.id ?? "")).toMatchObject({ delivery: { status: "stopped" } });
    answer({ sendMode: "unsupported", sendReason: "because" });
    await Bun.sleep(30);
    expect(state.sent).toEqual([]);
    expect(statuses(queue)).toEqual(["stopped"]);
    await queue.stop();
  });

  test("stops the running turn, and the next message is delivered", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.send = (text, signal) =>
      text === "one"
        ? new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new SendError("Kaiba stopped")));
          })
        : Promise.resolve();
    const one = queue.add("a", adapter, "s", "one");
    queue.add("a", adapter, "s", "two");
    await until(() => state.sent.length === 1, "the turn");
    expect(queue.interrupt("a", one?.id ?? "")).toMatchObject({ delivery: { status: "sending" } });
    // The status stays sending until send settles.
    expect(statuses(queue)[0]).toBe("sending");
    await until(() => statuses(queue).join() === "stopped,delivered", "the stop and the next message");
    expect(state.sent).toEqual(["one", "two"]);
    await queue.stop();
  });

  test("a withdrawal that meets a turn that just started stops that turn", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.held = true;
    state.send = (_text, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new SendError("Kaiba stopped")));
      });
    const one = queue.add("a", adapter, "s", "one");
    await Bun.sleep(20);
    expect(statuses(queue)).toEqual(["queued"]);
    // The page still shows "Waiting" when the user withdraws.
    state.held = false;
    await until(() => state.sent.length === 1, "the turn");
    expect(queue.interrupt("a", one?.id ?? "")).toMatchObject({ delivery: { status: "sending" } });
    await until(() => statuses(queue)[0] === "stopped", "the stop");
    await Bun.sleep(30);
    expect(state.sent).toEqual(["one"]);
    await queue.stop();
  });

  test("says what can be stopped, or why nothing can", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    const t3 = { ...adapter, noInterrupt: "Stop it there" };
    const no = (reason: string) => ({ deliveryId: null, reason });
    const other = no("Another program runs this session. Stop it there.");
    const nothing = no("No turn from Kaiba is running");
    expect([true, false, null].map((held) => queue.interruptOf("a", adapter, held))).toEqual([other, nothing, nothing]);
    // Nobody can tell whether T3 Code works, so its reason shows also while Kaiba sends nothing.
    expect([true, false, null].map((held) => queue.interruptOf("a", t3, held))).toEqual([
      other,
      nothing,
      no("Stop it there"),
    ]);

    let end = () => {};
    state.send = () => new Promise((_resolve, reject) => (end = () => reject(new SendError("Kaiba stopped"))));
    const id = queue.add("a", adapter, "s", "one")?.id ?? "";
    await until(() => state.sent.length === 1, "the turn");
    // The turn itself holds the session.
    expect(queue.interruptOf("a", adapter, true)).toEqual({ deliveryId: id, reason: null });
    expect(queue.interruptOf("a", t3, true)).toEqual(no("Stop it there"));
    queue.interrupt("a", id);
    expect(queue.interruptOf("a", adapter, true)).toEqual(no("Kaiba is stopping this turn"));
    end();
    await until(() => statuses(queue)[0] === "stopped", "the stop");
    expect(queue.interruptOf("a", adapter, false)).toEqual(nothing);
    await queue.stop();
  });

  test("a stopped turn that answers NotReadyError is not sent again", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.send = (_text, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new NotReadyError("The database is busy")));
      });
    const one = queue.add("a", adapter, "s", "one");
    await until(() => state.sent.length === 1, "the turn");
    queue.interrupt("a", one?.id ?? "");
    await until(() => statuses(queue)[0] === "stopped", "the stop");
    await Bun.sleep(30);
    expect(state.sent).toEqual(["one"]);
    expect(statuses(queue)).toEqual(["stopped"]);
    await queue.stop();
  });

  test("refuses a second stop, and a turn that has ended or is unknown", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.send = (_text, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new SendError("Kaiba stopped")));
      });
    const one = queue.add("a", adapter, "s", "one");
    await until(() => state.sent.length === 1, "the turn");
    const id = one?.id ?? "";
    expect(queue.interrupt("a", id)).toMatchObject({ delivery: { status: "sending" } });
    expect(queue.interrupt("a", id)).toEqual({ refusal: "Kaiba is stopping this turn" });
    await until(() => statuses(queue)[0] === "stopped", "the stop");
    expect(queue.interrupt("a", id)).toEqual({ refusal: "This turn has already ended." });
    expect(queue.interrupt("a", "unknown")).toEqual({ refusal: "This turn has already ended." });
    await queue.stop();
  });

  test("an agent that Kaiba cannot stop refuses a sending message, but a waiting one can be withdrawn", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    const reason = "OpenCode runs this turn in its own service, so Kaiba cannot stop it";
    const opencode = { ...adapter, noInterrupt: reason };
    let finish = () => {};
    state.send = () => new Promise((resolve) => (finish = resolve));
    const one = queue.add("a", opencode, "s", "one");
    const two = queue.add("a", opencode, "s", "two");
    await until(() => state.sent.length === 1, "the turn");
    expect(queue.interrupt("a", one?.id ?? "")).toEqual({ refusal: reason });
    expect(queue.interrupt("a", two?.id ?? "")).toMatchObject({ delivery: { status: "stopped" } });
    finish();
    await until(() => statuses(queue).join() === "delivered,stopped", "the end of the turn");
    expect(state.sent).toEqual(["one"]);
    await queue.stop();
  });

  test("withdrawing many waiting messages keeps the sending one and the order of add", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    let finish = () => {};
    state.send = () => new Promise((resolve) => (finish = resolve));
    const added = [queue.add("a", adapter, "s", "0")];
    await until(() => state.sent.length === 1, "the turn");
    for (let n = 1; n <= 12; n += 1) added.push(queue.add("a", adapter, "s", `${n}`));
    for (const delivery of added.slice(1)) {
      expect(queue.interrupt("a", delivery?.id ?? "")).toMatchObject({ delivery: { status: "stopped" } });
    }
    const positions = queue
      .list("a")
      .map(({ id }) => added.findIndex((delivery) => delivery?.id === id));
    expect(queue.list("a")[0]?.status).toBe("sending");
    expect(positions[0]).toBe(0);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    finish();
    await queue.stop();
    expect(state.sent).toEqual(["0"]);
  });

  test("a withdrawn message stays stopped when the sending one has to wait again", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    const turns: { resolve: () => void; reject: (error: Error) => void }[] = [];
    state.send = () => new Promise<void>((resolve, reject) => turns.push({ resolve, reject }));
    queue.add("a", adapter, "s", "one");
    const two = queue.add("a", adapter, "s", "two");
    await until(() => turns.length === 1, "the first try");
    expect(queue.interrupt("a", two?.id ?? "")).toMatchObject({ delivery: { status: "stopped" } });
    turns[0]?.reject(new NotReadyError("The database is busy"));
    await until(() => turns.length === 2, "the second try");
    expect(statuses(queue)).toEqual(["sending", "stopped"]);
    expect(state.sent).toEqual(["one", "one"]);
    turns[1]?.resolve();
    await until(() => statuses(queue).join() === "delivered,stopped", "the delivery");
    expect(state.sent).toEqual(["one", "one"]);
    await queue.stop();
  });
});

describe("a message that can stop being wanted", () => {
  test("is withdrawn while the session is held, also behind another message", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    state.held = true;
    let wanted = true;
    const seen: string[] = [];
    queue.add("a", adapter, "s", "from the user");
    queue.add("a", adapter, "s", "from Kaiba", {
      isWanted: () => wanted,
      onChange: ({ status }) => seen.push(status),
    });
    await Bun.sleep(30);
    expect(statuses(queue)).toEqual(["queued", "queued"]);
    wanted = false;
    await until(() => statuses(queue)[1] === "stopped", "the withdrawal");
    expect(statuses(queue)).toEqual(["queued", "stopped"]);
    state.held = false;
    await until(() => statuses(queue)[0] === "delivered", "the other delivery");
    expect(state.sent).toEqual(["from the user"]);
    expect(seen).toEqual(["stopped"]);
    await queue.stop();
  });

  test.each(["sendMode", "isHeld", "refresh"] as const)("is asked for after the last %s", async (step) => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    let wanted = true;
    const end = () => {
      wanted = false;
    };
    const ending: SessionAdapter = {
      ...adapter,
      sendMode: async (id) => {
        if (step === "sendMode") end();
        return adapter.sendMode(id);
      },
      isHeld: async (id) => {
        if (step === "isHeld") end();
        return adapter.isHeld(id);
      },
    };
    queue.add("a", ending, "s", "one", {
      isWanted: () => wanted,
      refresh: async () => {
        if (step === "refresh") end();
        return true;
      },
    });
    await until(() => statuses(queue)[0] === "stopped", "the withdrawal");
    expect(state.sent).toEqual([]);
    await queue.stop();
  });

  test("looks again whether the session is free after the refresh", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    let refreshed = 0;
    queue.add("a", adapter, "s", "one", {
      refresh: async () => {
        refreshed += 1;
        if (refreshed === 1) state.held = true;
        return true;
      },
    });
    await until(() => refreshed === 1, "the refresh");
    await Bun.sleep(30);
    // While the session is held, the host is not read again.
    expect({ refreshed, sent: state.sent }).toEqual({ refreshed: 1, sent: [] });
    state.held = false;
    await until(() => state.sent.length === 1, "the message");
    expect(refreshed).toBe(2);
    await queue.stop();
  });

  test("waits while the refresh cannot tell", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    let knows = false;
    queue.add("a", adapter, "s", "one", { refresh: async () => knows });
    await Bun.sleep(30);
    expect({ sent: state.sent, statuses: statuses(queue) }).toEqual({ sent: [], statuses: ["queued"] });
    knows = true;
    await until(() => state.sent.length === 1, "the message");
    await queue.stop();
  });

  test("reports each status", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue({ retryMs: 5 });
    const seen: string[] = [];
    let failures = 1;
    state.send = async () => {
      if (failures-- > 0) throw new NotReadyError("Busy");
    };
    queue.add("a", adapter, "s", "one", { onChange: ({ status }) => seen.push(status) });
    await until(() => seen.at(-1) === "delivered", "the delivery");
    expect(seen).toEqual(["sending", "queued", "sending", "delivered"]);
    await queue.stop();
  });

  test("says whether a session takes one more message", async () => {
    const { adapter, state } = makeAdapter();
    const queue = new DeliveryQueue();
    state.held = true;
    for (let count = 0; count < MAX_QUEUED; count += 1) {
      expect(queue.hasRoom("a")).toBe(true);
      queue.add("a", adapter, "s", "one");
    }
    expect(queue.hasRoom("a")).toBe(false);
    expect(queue.hasRoom("b")).toBe(true);
    await queue.stop();
    expect(queue.hasRoom("b")).toBe(false);
  });
});
