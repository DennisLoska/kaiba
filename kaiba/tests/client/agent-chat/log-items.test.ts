import { expect, test } from "bun:test";
import { logItems } from "../../../src/client/agent-chat/log-items.ts";
import type { SessionEntry } from "../../../src/shared/sessions.ts";

const entry = (id: string, role: SessionEntry["role"], ts: string | null = "2027-01-01T12:00:00.000Z"): SessionEntry => ({
  id,
  role,
  text: id,
  truncated: false,
  ts,
});
const shape = (entries: SessionEntry[]) =>
  logItems(entries).map((item) => `${item.id}:${item.entries.map(({ id }) => id).join("+")}`);

test("tool calls in a row are one item, which keeps its ID when more come", () => {
  const entries = [entry("a", "user"), entry("b", "tool"), entry("c", "tool"), entry("d", "assistant"), entry("e", "tool")];
  expect(shape(entries)).toEqual(["a:a", "b:b+c", "d:d", "e:e"]);
  expect(shape([...entries, entry("f", "tool")])).toEqual(["a:a", "b:b+c", "d:d", "e:e+f"]);
});

test("a new day gets a line, also between two tool calls", () => {
  const items = logItems([
    entry("a", "tool", "2026-12-30T12:00:00.000Z"),
    entry("b", "tool", "2027-01-01T12:00:00.000Z"),
    entry("c", "assistant", null),
    entry("d", "user", "2027-01-01T13:00:00.000Z"),
  ]);
  expect(items.map(({ id, day }) => [id, day !== null])).toEqual([
    ["a", true],
    ["b", true],
    ["c", false],
    ["d", false],
  ]);
});

test("the entries of the stream stay as they are", () => {
  const entries = [entry("a", "tool"), entry("b", "tool")];
  const before = structuredClone(entries);
  logItems(entries);
  expect(entries).toEqual(before);
});
