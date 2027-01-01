import { describe, expect, test } from "bun:test";
import type { Store } from "../../../src/client/canvas/storage.ts";
import { loadOpen, saveOpen } from "../../../src/client/dashboard/open.ts";

function memory(saved?: string): Store {
  const values = new Map(saved === undefined ? [] : [["kaiba:epics:list", saved]]);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
    removeItem: (key) => void values.delete(key),
  };
}
const NOTHING = { epics: new Set<string>(), done: undefined };

describe("what is open in the list of epics", () => {
  test("comes back after a reload", () => {
    const store = memory();
    saveOpen(store, { epics: new Set(["example-app-42", "example-app-60"]), done: false });
    expect(loadOpen(store)).toEqual({ epics: new Set(["example-app-42", "example-app-60"]), done: false });
  });

  test("is nothing at first, and nobody has chosen about the group of done epics", () => {
    expect(loadOpen(memory())).toEqual(NOTHING);
    expect(loadOpen(undefined)).toEqual(NOTHING);
    const store = memory();
    saveOpen(store, { epics: new Set(["example-app-42"]), done: undefined });
    expect(loadOpen(store).done).toBeUndefined();
  });

  test("leaves out what somebody else has written there", () => {
    for (const text of ["{", "null", "[]", '"text"', '{"epics":"a","done":"yes"}']) {
      expect(loadOpen(memory(text))).toEqual(NOTHING);
    }
    expect(loadOpen(memory('{"epics":["example-app-42",7,null],"done":true}'))).toEqual({
      epics: new Set(["example-app-42"]),
      done: true,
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
    expect(loadOpen(closed)).toEqual(NOTHING);
    expect(() => saveOpen(closed, NOTHING)).not.toThrow();
  });
});
