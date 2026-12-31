import { expect, test } from "bun:test";
import {
  DEFAULT_SETTINGS,
  loadPlacements,
  loadSettings,
  savePlacements,
  saveSettings,
} from "../../../src/client/canvas/storage.ts";

function memory(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}
const KEY = "kaiba:canvas:positions:example-app-42";

test("positions survive a reload, separately per epic and layout", () => {
  const store = memory();
  const placements = {
    "lanes-right": { "issue:43": { x: 1.5, y: -2 } },
    "compact-down": { "issue:44": { x: 3, y: 4 } },
    "compact-rows": { "issue:44": { x: 5, y: 6 } },
  };
  savePlacements(store, "example-app-42", placements);
  expect(loadPlacements(store, "example-app-42")).toEqual(placements);
  expect(loadPlacements(store, "example-app-43")).toEqual({});
});

test("positions of layouts that are gone are dropped on load", () => {
  const gone = {
    "lanes-down": { "issue:43": { x: 7, y: 8 } },
    "lanes-rows": { "issue:43": { x: 7, y: 8 } },
    "compact-right": { "issue:44": { x: 9, y: 10 } },
  };
  const store = memory({ [KEY]: JSON.stringify({ ...gone, "lanes-right": { a: { x: 1, y: 1 } } }) });
  expect(loadPlacements(store, "example-app-42")).toEqual({ "lanes-right": { a: { x: 1, y: 1 } } });
});

test("a reset leaves nothing behind", () => {
  const store = memory();
  savePlacements(store, "example-app-42", { "lanes-right": { a: { x: 1, y: 1 } } });
  savePlacements(store, "example-app-42", { "lanes-right": {} });
  expect(store.map.size).toBe(0);
});

test("damaged data is ignored as far as needed", () => {
  for (const text of [
    "",
    "null",
    "[]",
    "{",
    '{"lanes-right":5}',
    '{"other":{"a":{"x":1,"y":1}}}',
  ]) {
    expect(loadPlacements(memory({ [KEY]: text }), "example-app-42")).toEqual({});
  }
  const partly = '{"lanes-right":{"a":{"x":1,"y":2,"z":3},"b":{"x":"1","y":2},"c":null}}';
  expect(loadPlacements(memory({ [KEY]: partly }), "example-app-42")).toEqual({
    "lanes-right": { a: { x: 1, y: 2 } },
  });
});

test("storage that is missing or throws only forgets", () => {
  const broken = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("full");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  for (const store of [undefined, broken]) {
    savePlacements(store, "e", { "lanes-right": { a: { x: 1, y: 1 } } });
    expect(loadPlacements(store, "e")).toEqual({});
    saveSettings(store, DEFAULT_SETTINGS);
    expect(loadSettings(store)).toEqual(DEFAULT_SETTINGS);
  }
});

test("settings survive a reload, and unknown values become the default", () => {
  const store = memory();
  const settings = { animate: false, lanes: false } as const;
  saveSettings(store, settings);
  expect(loadSettings(store)).toEqual(settings);
  // Without a choice the page decides, so none is stored along with another setting.
  expect(loadSettings(store).orientation).toBeUndefined();
  for (const orientation of ["horizontal", "vertical"] as const) {
    saveSettings(store, { ...settings, orientation });
    expect(loadSettings(store)).toEqual({ ...settings, orientation });
  }
  const askew = memory({ "kaiba:canvas:settings": '{"orientation":"diagonal"}' });
  expect(loadSettings(askew)).toEqual(DEFAULT_SETTINGS);
  const odd = memory({ "kaiba:canvas:settings": '{"animate":"no"}' });
  expect(loadSettings(odd)).toEqual(DEFAULT_SETTINGS);
});

test("a stored mode is ignored, because the layout is the orientation alone", () => {
  const store = memory({
    "kaiba:canvas:settings": '{"mode":"compact","orientation":"vertical","animate":false}',
  });
  const loaded = loadSettings(store);
  expect(loaded).toEqual({ orientation: "vertical", animate: false, lanes: true });
  expect(Object.hasOwn(loaded, "mode")).toBe(false);
});

test("the jobs choice survives a reload, and is absent until the user chooses", () => {
  const store = memory();
  expect(Object.hasOwn(loadSettings(store), "jobs")).toBe(false);
  for (const jobs of [true, false]) {
    saveSettings(store, { ...DEFAULT_SETTINGS, jobs });
    expect(loadSettings(store)).toEqual({ ...DEFAULT_SETTINGS, jobs });
  }
});

test("a jobs value that is not a boolean is ignored", () => {
  for (const text of ['{"jobs":"yes"}', '{"jobs":1}', '{"jobs":null}']) {
    const loaded = loadSettings(memory({ "kaiba:canvas:settings": text }));
    expect(Object.hasOwn(loaded, "jobs")).toBe(false);
  }
});
