import { expect, test } from "bun:test";
import { listChats, loadChat, loadLatestChat } from "../../../src/client/chat/sessions.ts";

const serving = (answers: Record<string, Response>) => (url: string) =>
  Promise.resolve(answers[url] ?? new Response(null, { status: 404 }));

test("the latest conversation comes back", async () => {
  const messages = [{ id: "m", role: "user", parts: [] }];
  const fetcher = serving({
    "/api/chat/sessions": Response.json({ sessions: [{ id: "new/1" }, { id: "old" }] }),
    "/api/chat/sessions/new%2F1": Response.json({ id: "new/1", messages }),
  });
  expect(await loadLatestChat(fetcher)).toEqual({ id: "new/1", messages } as never);
});

test("without one, or when it is gone by now, the chat starts empty", async () => {
  expect(await loadLatestChat(serving({ "/api/chat/sessions": Response.json({ sessions: [] }) }))).toBeUndefined();
  const gone = serving({ "/api/chat/sessions": Response.json({ sessions: [{ id: "old" }] }) });
  expect(await loadLatestChat(gone)).toBeUndefined();
});

test("a failure is no empty conversation", () => {
  const broken = serving({ "/api/chat/sessions": new Response(null, { status: 500 }) });
  expect(loadLatestChat(broken)).rejects.toThrow("status 500");
});

test("the list has a title for every conversation, and skips what it cannot read", async () => {
  const sessions = [{ id: "a", title: "Rebase", updatedAt: 5 }, { id: "b", title: " " }, { title: "No ID" }, null];
  expect(await listChats(serving({ "/api/chat/sessions": Response.json({ sessions }) }))).toEqual([
    { id: "a", title: "Rebase", updatedAt: 5 },
    { id: "b", title: "Untitled chat", updatedAt: 0 },
  ]);
});

test("a conversation that is gone by now is none", async () => {
  expect(await loadChat("old", serving({}))).toBeUndefined();
});
