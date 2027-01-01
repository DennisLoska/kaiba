import { expect, test } from "bun:test";
import { noticeOf } from "../../../src/client/agent-chat/notice.ts";

const FINE: Parameters<typeof noticeOf>[0] = {
  hasFailed: false,
  needsConsent: false,
  support: { sendMode: "live", sendReason: null },
  isReplay: false,
  hasLeft: false,
  other: undefined,
};

test("without anything to say, the log gets the room", () => {
  expect(noticeOf(FINE)).toBeUndefined();
});

test("one line at a time: first what keeps the user from sending", () => {
  const all: typeof FINE = {
    hasFailed: true,
    needsConsent: true,
    support: { sendMode: "unsupported", sendReason: "The folder is gone" },
    isReplay: true,
    hasLeft: true,
    other: { provider: "codex" },
  };
  expect(noticeOf(all)?.action?.id).toBe("retry");
  expect(noticeOf({ ...all, hasFailed: false })?.action?.id).toBe("agree");
  const blocked = { ...all, hasFailed: false, needsConsent: false };
  expect(noticeOf(blocked)).toEqual({ text: "The folder is gone", tone: "warn" });
  const open = { ...blocked, support: FINE.support };
  expect(noticeOf(open)?.text).toBe("This session is no longer listed for this node. Another one is in use.");
  expect(noticeOf({ ...open, hasLeft: false })).toMatchObject({
    text: "Another session of this node is in use: Codex.",
    action: { id: "show-other" },
  });
  expect(noticeOf({ ...FINE, isReplay: true })?.text).toStartWith("This is live.");
});
