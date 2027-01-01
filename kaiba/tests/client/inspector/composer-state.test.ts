import { describe, expect, test } from "bun:test";
import {
  accept,
  begin,
  canSend,
  composerOf,
  type ComposerState,
  deliveryRows,
  discard,
  edit,
  EMPTY,
  insertSteering,
  insertWords,
  outbox,
  putBack,
  refuse,
  sendFailure,
  sendHint,
  settle,
} from "../../../src/client/inspector/composer-state.ts";
import { ApiError } from "../../../src/client/lib/api.ts";
import type { SessionDelivery } from "../../../src/shared/sessions.ts";

const delivery = (
  id: string,
  status: SessionDelivery["status"] = "queued",
  error: string | null = null,
): SessionDelivery => ({ id, status, createdAt: "2027-01-01T10:00:00.000Z", error });

const drafted = (draft: string): ComposerState => ({ ...EMPTY, draft });

describe("the transitions of a send", () => {
  test("begin empties the field at once, and accept keeps the text under its delivery ID", () => {
    const posting = begin(drafted("Hello"));
    expect(posting.posting).toBe("Hello");
    expect(posting.draft).toBe("");

    const accepted = accept(posting, delivery("d1"));
    expect(accepted.draft).toBe("");
    expect(accepted.posting).toBeNull();
    expect(accepted.sent).toEqual({ d1: "Hello" });
  });

  test("what is written while a send runs stays after the answer", () => {
    const next = edit(begin(drafted("Hello")), "And this");
    expect(accept(next, delivery("d1"))).toMatchObject({ draft: "And this", sent: { d1: "Hello" } });
    // The text that was not sent comes back in front of it.
    expect(refuse(next, "x")).toMatchObject({ draft: "Hello\n\nAnd this", posting: null, error: "x" });
  });

  test("begin then refuse brings the draft back and shows the error", () => {
    const refused = refuse(begin(drafted("Hello")), "x");
    expect(refused.draft).toBe("Hello");
    expect(refused.error).toBe("x");
    expect(refused.posting).toBeNull();
  });

  test("a failed known delivery with an empty draft puts its text back, once", () => {
    const sent = accept(begin(drafted("Hello")), delivery("d1"));
    const list = [delivery("d1", "failed", "Offline")];

    const back = settle(sent, list);
    expect(back.draft).toBe("Hello");
    expect(back.sent).not.toHaveProperty("d1");
    expect(settle(back, list)).toBe(back);
  });

  test("with a draft, a failed delivery is offered once and the draft stays as it is", () => {
    const sent = accept(begin(drafted("Hello")), delivery("d1"));
    const list = [delivery("d1", "failed", "Offline")];

    const offered = settle({ ...sent, draft: "Next" }, list);
    expect(offered.draft).toBe("Next");
    expect(offered.offered).toEqual(["d1"]);
    expect(settle(offered, list)).toBe(offered);
  });

  test("a failure before the 202 is seen only after accept, because the state can come first", () => {
    const posting = begin(drafted("Hello"));
    const early = [delivery("d1", "failed", "Offline")];
    expect(settle(posting, early)).toBe(posting);

    const accepted = accept(posting, delivery("d1"));
    const back = settle(accepted, early);
    expect(back.draft).toBe("Hello");
    expect(back.sent).not.toHaveProperty("d1");
  });

  test("two failures at once: the first fills the draft, the second is offered", () => {
    const first = accept(begin(drafted("One")), delivery("d1"));
    const second = accept(begin({ ...first, draft: "Two" }), delivery("d2"));
    const list = [delivery("d1", "failed", "Offline"), delivery("d2", "failed", "Offline")];

    const settled = settle(second, list);
    expect(settled.draft).toBe("One");
    expect(settled.offered).toEqual(["d2"]);
  });

  test("stopped and delivered never touch the draft, and an unknown ID is ignored", () => {
    const known = accept(begin(drafted("Hello")), delivery("d1"));

    const delivered = settle({ ...known, draft: "Next" }, [delivery("d1", "delivered")]);
    expect(delivered.draft).toBe("Next");
    expect(delivered.offered).toEqual([]);

    const stopped = settle({ ...known, draft: "Next" }, [delivery("d1", "stopped")]);
    expect(stopped.draft).toBe("Next");
    expect(stopped.offered).toEqual([]);

    const emptyDraft = settle(known, [delivery("d1", "stopped")]);
    expect(emptyDraft.draft).toBe("");

    const unknown = settle(known, [delivery("zz", "failed", "Offline")]);
    expect(unknown).toBe(known);
  });
});

describe("what the user does with the text", () => {
  const offered: ComposerState = {
    ...EMPTY,
    draft: "Next",
    sent: { d1: "One", d2: "Two" },
    offered: ["d1", "d2"],
  };

  test("edit changes the draft and clears the error", () => {
    const edited = edit({ ...drafted("Hello"), error: "x" }, "Hello you");
    expect(edited).toEqual(drafted("Hello you"));
  });

  test("putBack adds the text after the draft and takes back only this offer", () => {
    const back = putBack(offered, "d1");
    expect(back.draft).toBe("Next\n\nOne");
    expect(back.sent).toEqual({ d2: "Two" });
    expect(back.offered).toEqual(["d2"]);
    expect(settle(back, [delivery("d1", "failed", "Offline")])).toBe(back);
  });

  test("discard drops the text and leaves the draft", () => {
    const list = [delivery("d1", "failed", "Offline")];
    const rest = discard(offered, "d1");
    expect(rest.draft).toBe("Next");
    expect(rest.sent).toEqual({ d2: "Two" });
    expect(rest.offered).toEqual(["d2"]);
    expect(settle({ ...rest, draft: "" }, list).draft).toBe("");
  });

  test("an unknown ID changes nothing", () => {
    expect(putBack(offered, "zz")).toBe(offered);
    expect(discard(offered, "zz")).toBe(offered);
  });

  test("while a send runs nothing is put back, because its own text can still come back", () => {
    const posting = begin(offered);
    expect(putBack(posting, "d1")).toBe(posting);
  });
});

describe("the messages that are on their way", () => {
  const sent: ComposerState = { ...EMPTY, sent: { d1: "Rebase, please." } };
  const entry = (text: string, ts: string | null = "2027-01-01T10:00:01.000Z", role: "user" | "assistant" = "user") => ({
    role,
    text,
    ts,
    truncated: false,
  });

  test("a message shows from the first moment, without an answer of the server", () => {
    expect(outbox(begin(drafted("Hello")), [], [])).toEqual([
      { id: "posting", status: "posting", error: null, text: "Hello", offered: false },
    ]);
  });

  test("the log can have it before the server answers", () => {
    const posting = begin(drafted("Hello"), Date.parse("2027-01-01T10:00:00.000Z"));
    expect(outbox(posting, [], [entry("Hello")])).toEqual([]);
    expect(outbox(posting, [], [entry("Hello", "2027-01-01T09:00:00.000Z")])).toHaveLength(1);
  });

  test("it goes as soon as the log has it, so nobody sees it twice", () => {
    for (const status of ["queued", "sending", "delivered"] as const) {
      const list = [delivery("d1", status)];
      expect(outbox(sent, list, [])).toMatchObject([{ id: "d1", status, text: "Rebase, please." }]);
      expect(outbox(sent, list, [entry("Rebase, please.\n")])).toEqual([]);
    }
  });

  test("the same words from before, of the agent or without a time are not the message", () => {
    const list = [delivery("d1", "sending")];
    for (const other of [
      entry("Rebase, please.", "2027-01-01T09:00:00.000Z"),
      entry("Rebase, please.", null),
      entry("Rebase, please.", undefined, "assistant"),
      entry("Something else"),
    ]) {
      expect(outbox(sent, list, [other])).toHaveLength(1);
    }
  });

  test("a failed or stopped one stays, whatever the log has", () => {
    for (const status of ["failed", "stopped"] as const) {
      expect(outbox(sent, [delivery("d1", status, "Offline")], [entry("Rebase, please.")])).toMatchObject([{ status }]);
    }
  });

  test("one that somebody else sent is gone when it has arrived", () => {
    expect(outbox(EMPTY, [delivery("d1", "queued")], [])).toMatchObject([{ text: undefined }]);
    expect(outbox(EMPTY, [delivery("d1", "delivered")], [])).toEqual([]);
    // While it waits, what the log has last is another message.
    expect(outbox(EMPTY, [delivery("d1", "queued")], [entry("Another one")])).toHaveLength(1);
    expect(outbox(EMPTY, [delivery("d1", "sending")], [entry("This one")])).toEqual([]);
  });
});

describe("the text that is sent", () => {
  test("spoken words go on where the draft ends", () => {
    expect(insertWords("  ", "use SQLite")).toBe("use SQLite");
    expect(insertWords("Please ", "use SQLite")).toBe("Please use SQLite");
  });

  test("steering text goes after an existing draft, but only once", () => {
    expect(insertSteering("", "A")).toBe("A");
    expect(insertSteering("B", "A")).toBe("B\n\nA");
    expect(insertSteering("B\n\nA", "A")).toBe("B\n\nA");
    expect(insertSteering("A", "A")).toBe("A");
  });

  test("a draft that only happens to end with the same letters does not swallow the text", () => {
    expect(insertSteering("this looks ok", "ok")).toBe("this looks ok\n\nok");
    expect(insertSteering("B\nok", "ok")).toBe("B\nok\n\nok");
  });

  test("canSend is false for blank text, for 8,001 characters and while a send runs", () => {
    expect(canSend(drafted(""))).toBe(false);
    expect(canSend(drafted(" \n\t "))).toBe(false);
    expect(canSend(drafted("x".repeat(8_000)))).toBe(true);
    expect(canSend(drafted("x".repeat(8_001)))).toBe(false);
    expect(canSend({ ...drafted("Hello"), posting: "Hello" })).toBe(false);
  });

  test("a failure has the text that the user needs to read", () => {
    const network =
      "No answer from Kaiba. The message may have arrived. Check the log before you send it again.";
    expect(sendFailure(new ApiError(404, "Not found"))).toBe(
      "Kaiba has restarted. Send it again.",
    );
    expect(sendFailure(new ApiError(403, "Origin not allowed"))).toBe("Origin not allowed");
    expect(sendFailure(new ApiError(409, "Delivery already stopped"))).toBe(
      "Delivery already stopped",
    );
    expect(sendFailure(new ApiError(429, "Too many messages"))).toBe("Too many messages");
    expect(sendFailure(new TypeError("Failed to fetch"))).toBe(network);
    expect(sendFailure(new DOMException("The operation timed out.", "TimeoutError"))).toBe(
      network,
    );
  });
});

describe("the rows and the hint", () => {
  test("only the queued row of a list with a delivered, a failed and a queued one", () => {
    const rows = deliveryRows(EMPTY, [
      delivery("d1", "delivered"),
      delivery("d2", "failed", "Offline"),
      delivery("d3", "queued"),
    ]);
    expect(rows.map(({ id }) => id)).toEqual(["d3"]);
    expect(rows[0]).toMatchObject({ status: "queued", offered: false, text: undefined });
  });

  test("the last one of two delivered rows is the only row", () => {
    const rows = deliveryRows(EMPTY, [delivery("d1", "delivered"), delivery("d2", "delivered")]);
    expect(rows.map(({ id }) => id)).toEqual(["d2"]);
  });

  test("an offered ID that the server has dropped still has a row with its text", () => {
    const state: ComposerState = { ...EMPTY, sent: { d9: "Lost text" }, offered: ["d9"] };
    const rows = deliveryRows(state, []);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "d9", offered: true, text: "Lost text" });
  });

  test("the hint names the first reason that holds: mention, unsupported, sending, live, held, free", () => {
    const free: Parameters<typeof sendHint>[0] = {
      sendMode: "when-idle",
      sendReason: null,
      held: false,
      isSending: false,
      needsConsent: false,
    };
    expect(sendHint(free)).toBe("Kaiba resumes the session with this message.");
    expect(sendHint({ ...free, held: true })).toBe(
      "Waits until the other program closes this session. It does not reach the running turn.",
    );
    expect(sendHint({ ...free, sendMode: "live" })).toBe("The agent gets this at once.");
    // A session that Kaiba sends to is also held, so the sending text comes first.
    expect(sendHint({ ...free, held: true, isSending: true })).toBe(
      "Waits until the current turn ends.",
    );
    expect(sendHint({ ...free, sendMode: "unsupported", sendReason: "Reason" })).toBe("Reason");
    expect(sendHint({ ...free, sendMode: "unsupported", sendReason: "Reason", needsConsent: true })).toBe(
      "This session only mentions the node.",
    );
  });

  test("composers of two sessions do not share a draft", () => {
    const a = composerOf("a");
    const b = composerOf("b");
    a.update((s) => ({ ...s, draft: "Only in a" }));
    expect(composerOf("a").state().draft).toBe("Only in a");
    expect(b.state().draft).toBe("");
  });
});
