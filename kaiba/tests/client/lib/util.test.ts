import { describe, expect, test } from "bun:test";
import { isRecord, toggleSet } from "../../../src/client/lib/util.ts";

describe("isRecord", () => {
  test("accepts plain objects and rejects null, arrays, and primitives", () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord(["a"])).toBe(false);
    expect(isRecord("text")).toBe(false);
    expect(isRecord(42)).toBe(false);
    expect(isRecord(true)).toBe(false);
  });
});

describe("toggleSet", () => {
  test("toggles values without mutating the original set", () => {
    const start = new Set(["a", "b"]);
    const added = toggleSet(start, "c");
    expect([...added]).toEqual(["a", "b", "c"]);
    expect([...start]).toEqual(["a", "b"]);

    const removed = toggleSet(added, "b");
    expect([...removed]).toEqual(["a", "c"]);
  });

  test("honors explicit include flag", () => {
    const start = new Set([1, 2]);
    expect([...toggleSet(start, 2, true)]).toEqual([1, 2]);
    expect([...toggleSet(start, 3, true)]).toEqual([1, 2, 3]);
    expect([...toggleSet(start, 1, false)]).toEqual([2]);
    expect([...toggleSet(start, 9, false)]).toEqual([1, 2]);
  });
});
