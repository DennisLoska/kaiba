import { describe, expect, test } from "bun:test";
import {
  begin,
  canNudge,
  latestMessage,
  NOT_SENT,
  nudgeFailure,
  offerOf,
  refusalOf,
  refuse,
  succeed,
  targetOf,
} from "../../../src/client/inspector/wait-state.ts";
import { ApiError } from "../../../src/client/lib/api.ts";
import type { WaitTarget } from "../../../src/shared/waits.ts";
import { message, wait } from "../waits.ts";

const target = (sessionId: string): WaitTarget => ({
  sessionId,
  provider: "claudeAgent",
  title: null,
});
const stuck = wait({
  level: "stuck",
  offer: { text: "Go on.", targets: [target("a"), target("b")] },
});

describe("sending", () => {
  test("is possible once, for a stuck wait with somebody who can take the message", () => {
    expect(canNudge(NOT_SENT, stuck)).toBe(true);
    expect(canNudge(NOT_SENT, undefined)).toBe(false);
    expect(canNudge(NOT_SENT, wait())).toBe(false);
    expect(canNudge(NOT_SENT, { ...stuck, offer: { text: "Go on.", targets: [] } })).toBe(false);
    expect(canNudge(begin(NOT_SENT, stuck.id), stuck)).toBe(false);
  });

  test("hides the offer at once, before the detail has loaded again", () => {
    const sent = succeed(message({ wait_id: stuck.id }));
    expect(canNudge(sent, stuck)).toBe(false);
    expect(offerOf(sent, stuck)).toBeUndefined();
    // Another wait of the same node gets its own message.
    expect(offerOf(sent, { ...stuck, id: "event:90" })).toBe(stuck.offer ?? undefined);
  });

  test("is possible again after a refusal, which belongs to its wait", () => {
    const refused = refuse(stuck.id, "This session is gone");
    expect(canNudge(refused, stuck)).toBe(true);
    expect(refusalOf(refused, stuck)).toBe("This session is gone");
    expect(refusalOf(refused, { ...stuck, id: "event:90" })).toBeUndefined();
    // The reason is most useful when the wait has ended meanwhile.
    expect(refusalOf(refused, undefined)).toBe("This session is gone");
    expect(refusalOf(begin(refused, stuck.id), stuck)).toBeUndefined();
  });
});

test("a refusal is the words of the server, and no answer leaves it open", () => {
  expect(nudgeFailure(new ApiError(409, "The wait is over"))).toBe("The wait is over");
  expect(nudgeFailure(new TypeError("fetch failed"))).toContain("may have been sent");
});

test("the message goes to the chosen session, or to the best match when that one has left", () => {
  const targets = [target("a"), target("b")];
  expect(targetOf(targets, undefined)?.sessionId).toBe("a");
  expect(targetOf(targets, "b")?.sessionId).toBe("b");
  expect(targetOf(targets, "gone")?.sessionId).toBe("a");
  expect(targetOf([], "a")).toBeUndefined();
});

test("the latest message is that of the server, unless the page knows a newer one", () => {
  const sent = message({ sent_at: "2026-01-05T11:05:00.000Z" });
  const delivered = { ...sent, status: "delivered" as const };
  const older = message({ wait_id: "event:20", sent_at: "2026-01-05T09:00:00.000Z" });
  expect(latestMessage(NOT_SENT, undefined)).toBeUndefined();
  expect(latestMessage(NOT_SENT, older)).toBe(older);
  expect(latestMessage(succeed(sent), undefined)).toBe(sent);
  expect(latestMessage(succeed(sent), older)).toBe(sent);
  expect(latestMessage(succeed(sent), delivered)).toBe(delivered);
});
