import { describe, expect, test } from "bun:test";
import type { Store } from "../../../src/client/canvas/storage.ts";
import { type Expanded, loadExpanded, saveExpanded } from "../../../src/client/kaiba/expanded.ts";

const KEY = "kaiba:epics:agents";

function memory(saved?: string): Store & { values: Map<string, string> } {
  const values = new Map(saved === undefined ? [] : [[KEY, saved]]);
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}
const NOTHING: Expanded = { epics: {}, done: new Set<string>() };

describe("which epics show their agents", () => {
  test("comes back after a reload", () => {
    const store = memory();
    const value: Expanded = {
      epics: { "example-app-42": true, "example-app-60": false },
      done: new Set(["example-app-42"]),
    };
    saveExpanded(store, value);
    expect(loadExpanded(store)).toEqual(value);
  });

  test("is nothing at first", () => {
    expect(loadExpanded(memory())).toEqual(NOTHING);
    expect(loadExpanded(undefined)).toEqual(NOTHING);
  });

  test("is saved under the key of the agents", () => {
    const store = memory();
    saveExpanded(store, { epics: { "example-app-42": true }, done: new Set() });
    expect(store.values.has(KEY)).toBe(true);
  });

  test("leaves out what somebody else has written there", () => {
    for (const text of ["{", "null", "[]", '"text"', '{"epics":"a","done":"yes"}', '{"epics":[true],"done":{}}']) {
      expect(loadExpanded(memory(text))).toEqual(NOTHING);
    }
  });

  test("keeps only the booleans of the epics and the IDs of the done ones", () => {
    const store = memory('{"epics":{"example-app-42":true,"example-app-60":"yes","example-app-7":7,"example-app-8":false},"done":["example-app-42",7,null]}');
    expect(loadExpanded(store)).toEqual({
      epics: { "example-app-42": true, "example-app-8": false },
      done: new Set(["example-app-42"]),
    });
  });

  test("a storage that is full or closed costs only the memory", () => {
    const closed: Store = {
      getItem: () => {
        throw new Error("closed");
      },
      setItem: () => {
        throw new Error("full");
      },
      removeItem: () => {},
    };
    expect(loadExpanded(closed)).toEqual(NOTHING);
    expect(() => saveExpanded(closed, NOTHING)).not.toThrow();
  });
});
