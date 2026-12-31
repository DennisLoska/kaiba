import { expect, test } from "bun:test";
import { firstAfter, scrollToReveal } from "../../../src/client/inspector/events.ts";

test("the line of the replay is before the first later event", () => {
  expect(firstAfter([12, 20, 26], 20)).toBe(26);
  expect(firstAfter([12, 20, 26], 21)).toBe(26);
  expect(firstAfter([12, 20, 26], 0)).toBe(12);
  expect(firstAfter([12, 20, 26], 26)).toBeUndefined();
  expect(firstAfter([], 5)).toBeUndefined();
});

test("a list scrolls only as far as an event needs", () => {
  const list = { top: 100, bottom: 500 };
  expect(scrollToReveal({ top: 200, bottom: 300 }, list)).toBe(0);
  expect(scrollToReveal({ top: 40, bottom: 90 }, list)).toBe(-68);
  expect(scrollToReveal({ top: 480, bottom: 560 }, list)).toBe(68);
  // Taller than the list, so its beginning counts.
  expect(scrollToReveal({ top: 300, bottom: 900 }, list)).toBe(192);
});
