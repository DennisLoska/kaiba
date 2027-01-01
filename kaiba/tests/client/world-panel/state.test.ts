import { describe, expect, test } from "bun:test";
import type { Store } from "../../../src/client/canvas/storage.ts";
import { createPanelState } from "../../../src/client/world-panel/state.ts";

const KEY = "kaiba:world-panel";

/** One storage and the tabs that share it. Each tab hears about the changes of the others. */
function browser(initial?: string) {
  const map = new Map(initial === undefined ? [] : [[KEY, initial]]);
  const tabs: ((event: StorageEvent) => void)[] = [];
  const tell = (from: number, key: string | null) =>
    tabs.forEach((listener, index) => index !== from && listener({ key } as StorageEvent));
  const openTab = () => {
    const index = tabs.length;
    const store: Store = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
        tell(index, key);
      },
      removeItem: (key) => void map.delete(key),
    };
    return createPanelState(store, {
      addEventListener: (_: string, listener: unknown) => void tabs.push(listener as (typeof tabs)[number]),
    } as Pick<Window, "addEventListener">);
  };
  return { map, openTab, tell };
}

describe("the memory of the panel", () => {
  test("is closed and without a choice at first", () => {
    const tab = browser().openTab();
    expect([tab.isOpen(), tab.choice(), tab.lastGpus()]).toEqual([false, {}, undefined]);
  });

  test("lasts over a reload", () => {
    const { openTab } = browser();
    const before = openTab();
    before.setOpen(true);
    before.choose("tmp", true);
    before.choose("cpu", false);
    before.rememberGpus(["A"]);
    const after = openTab();
    expect(after.isOpen()).toBe(true);
    expect(after.choice()).toEqual({ tmp: true, cpu: false });
    expect(after.lastGpus()).toEqual(["A"]);
  });

  test("is the same in two tabs, also when the storage is cleared", () => {
    const { map, openTab, tell } = browser();
    const [one, two] = [openTab(), openTab()];
    one.setOpen(true);
    two.choose("tmp", true);
    one.choose("quota", true);
    for (const tab of [one, two]) {
      expect(tab.isOpen()).toBe(true);
      expect(tab.choice()).toEqual({ tmp: true, quota: true });
    }
    map.clear();
    tell(-1, null);
    expect(two.isOpen()).toBe(false);
  });

  test("ignores what is broken, and keeps the rest", () => {
    for (const broken of ["", "no json", "null", "[]", "7", '{"open":"yes","rows":[1],"gpus":[2]}']) {
      const tab = browser(broken).openTab();
      expect([tab.isOpen(), tab.choice(), tab.lastGpus()]).toEqual([false, {}, undefined]);
    }
    const tab = browser('{"open":true,"rows":{"cpu":false,"ram":"no"}}').openTab();
    expect(tab.isOpen()).toBe(true);
    expect(tab.choice()).toEqual({ cpu: false });
  });

  test("works with a storage that can be read but is full", () => {
    const map = new Map([[KEY, '{"open":false,"rows":{"cpu":false}}']]);
    let isFull = true;
    const store: Store = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        if (isFull) throw new Error("Quota exceeded");
        map.set(key, value);
      },
      removeItem: () => {},
    };
    const tab = createPanelState(store, undefined);
    tab.setOpen(true);
    tab.rememberGpus(["A"]);
    tab.choose("tmp", true);
    tab.choose("quota", true);
    expect(tab.isOpen()).toBe(true);
    expect(tab.choice()).toEqual({ cpu: false, tmp: true, quota: true });
    isFull = false;
    tab.choose("ram", false);
    expect(createPanelState(store, undefined).choice()).toEqual({ cpu: false, tmp: true, quota: true, ram: false });
    expect(createPanelState(store, undefined).isOpen()).toBe(true);
  });

  test("works for the page without a storage that can be read or written", () => {
    const fail = () => {
      throw new Error("Denied");
    };
    for (const store of [undefined, { getItem: fail, setItem: fail, removeItem: fail }]) {
      const tab = createPanelState(store, undefined);
      tab.setOpen(true);
      tab.choose("tmp", true);
      expect(tab.isOpen()).toBe(true);
      expect(tab.choice()).toEqual({ tmp: true });
    }
  });
});
