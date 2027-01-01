import { expect, test } from "bun:test";
import { checkGoal } from "../../../server/ai/goal.ts";
import { MAX_GOAL_CHARS } from "../../../src/shared/ai.ts";

test("keeps a goal as it is, apart from the space around it", () => {
  for (const goal of ["Fix the login", "a\n\tb", "$(touch x); --help", "Größe 東京 🚀", "x".repeat(MAX_GOAL_CHARS)]) {
    expect(checkGoal(goal)).toEqual({ ok: true, value: goal });
  }
  expect(checkGoal(" \n Fix it \n")).toEqual({ ok: true, value: "Fix it" });
});

test("rejects what is no goal and everything that the card could not show", () => {
  const bad: unknown[] = [undefined, null, 1, {}, ["x"], "", " \n\t ", "x".repeat(MAX_GOAL_CHARS + 1)];
  // Control characters, bidirectional overrides, zero-width and tag characters, and other invisible ones.
  for (const code of [
    0x00, 0x07, 0x08, 0x0d, 0x1b, 0x7f, 0x85, 0xad, 0x34f, 0x61c, 0x115f, 0x180e, 0x200b, 0x200d, 0x200e,
    0x2028, 0x2029, 0x202e, 0x2060, 0x2066, 0x2069, 0x3164, 0xd800, 0xdfff, 0xfe0f, 0xfeff, 0xffa0, 0xe0041,
    0xe0100,
  ]) {
    bad.push(`Fix${String.fromCodePoint(code)}it`);
  }
  for (const goal of bad) expect(checkGoal(goal).ok, JSON.stringify(goal)?.slice(0, 40)).toBe(false);
});
