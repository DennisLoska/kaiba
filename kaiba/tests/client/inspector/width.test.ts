import { expect, test } from "bun:test";
import { fitWidth, loadWidths, saveWidths, widestIn } from "../../../src/client/inspector/width.ts";

const memory = (text: string | null = null) => {
  let saved = text;
  return {
    getItem: () => saved,
    setItem: (_: string, value: string) => void (saved = value),
    removeItem: () => void (saved = null),
  };
};

test("a chat is wider than the overview until the user says otherwise", () => {
  expect(fitWidth(undefined, "chat", 1600)).toBeGreaterThan(fitWidth(undefined, "overview", 1600) + 150);
  expect(fitWidth(600, "overview", 1600)).toBe(600);
  expect(fitWidth(600, "chat", 1600)).toBe(600);
});

test("the panel leaves room for the page next to it, and never gets too narrow to read", () => {
  expect(fitWidth(5_000, "chat", 2_560)).toBe(widestIn(2_560));
  expect(fitWidth(10, "chat", 1_600)).toBe(320);
  expect(fitWidth(undefined, "chat", 768)).toBeLessThanOrEqual(768 - 280);
  // There is no room for both, and then the panel is the one that somebody reads.
  expect(fitWidth(700, "chat", 400)).toBe(320);
});

test("each view remembers its own width", () => {
  const store = memory();
  expect(loadWidths(store)).toEqual({});
  saveWidths(store, { chat: 640 });
  expect(loadWidths(store)).toEqual({ chat: 640 });
  saveWidths(store, { chat: 640, overview: 400 });
  expect(loadWidths(store)).toEqual({ chat: 640, overview: 400 });
});

test("a damaged or missing storage means no choice", () => {
  for (const text of ["", "null", "[]", "{", '{"chat":"640"}', '{"chat":null,"other":5}']) {
    expect(loadWidths(memory(text))).toEqual({});
  }
  expect(loadWidths(undefined)).toEqual({});
  const broken = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("full"); },
    removeItem: () => { throw new Error("denied"); },
  };
  expect(loadWidths(broken)).toEqual({});
  expect(() => saveWidths(broken, { chat: 1 })).not.toThrow();
});
