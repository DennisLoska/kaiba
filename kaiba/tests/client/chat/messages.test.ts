import { expect, test } from "bun:test";
import {
  type Countdown,
  createMessageApi,
  nextLook,
  noteArrival,
  parseMessage,
  startCountdown,
  takeArrival,
  tick,
} from "../../../src/client/chat/actions.ts";
import type { MessageState, MessageView } from "../../../src/shared/ai.ts";

const ID = "0123456789abcdef".repeat(2);
const MESSAGE: MessageView = {
  id: ID,
  epicId: "example-app-42",
  epicTitle: "Offline mode",
  nodeId: "issue:43",
  nodeLabel: "Add a note store",
  session: { id: "a1".repeat(16), provider: "t3code", title: null },
  text: "Rebase on main",
  state: "pending",
  expiresAt: "2026-01-05T10:10:00.000Z",
  needsClick: null,
};

test("only a whole message becomes a card", () => {
  expect(parseMessage(MESSAGE)).toEqual(MESSAGE);
  expect(parseMessage({ ...MESSAGE, state: "failed", error: "e", extra: 1 })).toEqual({ ...MESSAGE, state: "failed", error: "e" });
  for (const broken of [
    null,
    { ...MESSAGE, id: "../confirm" },
    { ...MESSAGE, state: "running" },
    { ...MESSAGE, text: undefined },
    { ...MESSAGE, session: null },
    { ...MESSAGE, session: { ...MESSAGE.session, provider: "other" } },
    { ...MESSAGE, expiresAt: "soon" },
  ]) {
    expect(parseMessage(broken)).toBeNull();
  }
  // Only a clear "no reason" lets it go out by itself.
  for (const needsClick of [undefined, 0, false]) expect(parseMessage({ ...MESSAGE, needsClick })?.needsClick).toBeString();
});

test("the page sends the ID and nothing of the text", async () => {
  const calls: unknown[] = [];
  const api = createMessageApi(async (url, init) => {
    calls.push([url, init?.method ?? "GET", init?.body ?? null]);
    return Response.json({ ...MESSAGE, state: "queued" });
  });
  expect(await api.confirm(ID)).toMatchObject({ ok: true, action: { state: "queued" } });
  await api.dismiss(ID);
  await api.read(ID);
  expect(calls).toEqual([
    [`/api/ai/messages/${ID}/confirm`, "POST", "{}"],
    [`/api/ai/messages/${ID}/dismiss`, "POST", "{}"],
    [`/api/ai/messages/${ID}`, "GET", null],
  ]);
});

test("a card looks again while its message is on its way", () => {
  const look = (state: MessageState) => nextLook({ ...MESSAGE, state }, Date.parse(MESSAGE.expiresAt) - 60_000);
  for (const state of ["queued", "sending"] as const) expect(look(state)).toBe(3_000);
  expect(look("pending")).toBe(63_000);
  for (const state of ["delivered", "failed", "stopped", "dismissed", "expired"] as const) expect(look(state)).toBeUndefined();
});

test("a message arrives once, and only for a card that appears at once", () => {
  expect(takeArrival(ID, 0)).toBe(false);
  noteArrival(ID, 0);
  expect(takeArrival(ID, 2_000)).toBe(true);
  expect(takeArrival(ID, 2_000)).toBe(false);
  noteArrival(ID, 0);
  expect(takeArrival(ID, 3_001)).toBe(false);
  noteArrival(ID, 0);
  noteArrival("another", 10_000);
  expect(takeArrival(ID, 1_000)).toBe(false);
});

test("the countdown takes five seconds and ends for good when the page has slept", () => {
  let now = 1_000;
  let countdown: Countdown | "over" | "stopped" = startCountdown(now);
  let ticks = 0;
  while (typeof countdown === "object") {
    now += 1_000;
    ticks += 1;
    countdown = tick(countdown, now);
  }
  expect([countdown, ticks]).toEqual(["over", 5]);
  expect(tick(startCountdown(0), 60_000)).toBe("stopped");
  expect(tick(startCountdown(10_000), 0)).toBe("stopped");
});
