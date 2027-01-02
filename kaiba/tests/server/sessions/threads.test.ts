import { expect, test } from "bun:test";
import type { SessionAdapter, SessionRecord } from "../../../server/sessions/adapter.ts";
import { joinThreads } from "../../../server/sessions/threads.ts";
import type { MatchType, SessionProvider } from "../../../src/shared/sessions.ts";
import { sessionRecord } from "./helpers.ts";

function setup() {
  const sent: string[] = [];
  const gone = new Set<string>();
  const adapterOf = (provider: SessionProvider): SessionAdapter => ({
    provider,
    ...(provider === "t3code" && { noInterrupt: "Stop it there" }),
    list: async () => [],
    tail: async (id, cursor) =>
      gone.has(provider)
        ? null
        : {
            entries: [{ id: "1", role: provider === "t3code" ? "assistant" : "tool", text: `${provider} ${id} ${cursor}`, truncated: false, ts: null }],
            reset: cursor === null,
            cursor: `cursor of ${provider}`,
          },
    sendMode: async () => ({ sendMode: provider === "t3code" ? "live" : "when-idle", sendReason: null }),
    isHeld: async () => null,
    send: async (id, text) => {
      sent.push(`${provider} ${id}: ${text}`);
    },
  });
  const [t3, claude, codex] = [adapterOf("t3code"), adapterOf("claudeAgent"), adapterOf("codex")];
  const found = (adapter: SessionAdapter, nativeId: string, matchType: MatchType, extra: Partial<SessionRecord> = {}) => ({
    adapter,
    session: { ...sessionRecord({ nativeId, updatedMs: 1, ...extra }), matchType },
  });
  return { sent, gone, t3, claude, codex, found };
}

test("a thread and its native sessions are one entry", async () => {
  const { sent, t3, claude, codex, found } = setup();
  const thread = found(t3, "t", "branch", { title: "Store", natives: ["codex:b", "claudeAgent:a", "opencode:gone"] });
  const other = found(codex, "c", "mention");
  const [only, rest, ...more] = joinThreads([
    found(claude, "a", "thread", { updatedMs: 9 }),
    thread,
    found(codex, "b", "worktree", { updatedMs: 5, branch: "feat/43-store", cwd: "/tree" }),
    other,
  ]);
  expect([rest, more]).toEqual([other, []]);
  expect(only?.session).toMatchObject({ nativeId: "t", title: "Store", matchType: "thread", updatedMs: 9, branch: "feat/43-store" });
  // The files of a thread can be where any of its sessions works.
  expect(only?.session.parts).toEqual([
    { provider: "codex", nativeId: "b", cwd: "/tree" },
    { provider: "claudeAgent", nativeId: "a", cwd: null },
  ]);
  expect(only?.adapter).toMatchObject({ provider: "t3code", noInterrupt: "Stop it there" });

  // The log is that of the latest one, with its tools, and messages go through T3 Code.
  const tail = await only?.adapter.tail("t", null);
  expect(tail?.entries).toMatchObject([{ role: "tool", text: "codex b null" }]);
  expect((await only?.adapter.tail("t", tail?.cursor))?.entries).toMatchObject([{ text: "codex b cursor of codex" }]);
  await only?.adapter.send("t", "next", new AbortController().signal);
  expect(sent).toEqual(["t3code t: next"]);
  expect((await only?.adapter.sendMode("t"))?.sendMode).toBe("live");
});

test("the texts of T3 Code are shown when the transcript is gone, and never said to be the whole log", async () => {
  const { gone, t3, codex, found } = setup();
  const [only] = joinThreads([found(t3, "t", "thread", { natives: ["codex:b"] }), found(codex, "b", "thread")]);
  const before = await only?.adapter.tail("t", null);
  gone.add("codex");
  // Who asks for the last entry looks for a question, which those texts do not show.
  expect(await only?.adapter.tail("t", null, true)).toBeNull();
  // A page that shows the transcript does not lose it for one failure.
  expect(await only?.adapter.tail("t", before?.cursor)).toBeNull();
  const texts = await only?.adapter.tail("t", null);
  expect(texts).toMatchObject({ reset: true, entries: [{ text: "t3code t null" }] });
  expect(await only?.adapter.tail("t", texts?.cursor)).toMatchObject({ entries: [{ text: "t3code t cursor of t3code" }] });
  gone.clear();
  expect(await only?.adapter.tail("t", texts?.cursor)).toMatchObject({ reset: true, entries: [{ text: "codex b null" }] });
});

test("without the native session, the thread stays as it is", () => {
  const { t3, codex, found } = setup();
  const all = [found(t3, "t", "thread", { natives: ["codex:b"] }), found(codex, "c", "thread"), found(t3, "u", "thread")];
  expect(joinThreads(all)).toEqual(all);
});
