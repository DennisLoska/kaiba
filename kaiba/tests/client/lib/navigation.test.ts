import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";

type Navigation = typeof import("../../../src/client/lib/navigation.ts");

/**
 * The part of `window` that the navigation module touches. It keeps the history it is given, as
 * the path and query after each change, and the scrolls.
 */
function fakeWindow() {
  const url = new URL("/", "http://kaiba.test");
  const listeners: (() => void)[] = [];
  const log = { history: [] as string[], scrolls: [] as [number, number][] };
  const move = (to: string) => {
    url.href = new URL(to, url.href).href;
    return `${url.pathname}${url.search}${url.hash}`;
  };
  const window = {
    location: {
      get pathname() {
        return url.pathname;
      },
      get search() {
        return url.search;
      },
      get hash() {
        return url.hash;
      },
      get href() {
        return url.href;
      },
    },
    history: {
      pushState: (_state: unknown, _title: string, to: string) => {
        log.history.push(`push ${move(to)}`);
      },
      replaceState: (_state: unknown, _title: string, to: string) => {
        log.history.push(`replace ${move(to)}`);
      },
    },
    addEventListener: (type: string, listener: () => void) => {
      if (type === "popstate") listeners.push(listener);
    },
    scrollTo: (x: number, y: number) => {
      log.scrolls.push([x, y]);
    },
  };
  return {
    window,
    log,
    /** The back or forward button: the address changes, then popstate fires. */
    popTo(to: string) {
      move(to);
      for (const listener of listeners) listener();
    },
    clear() {
      log.history.length = 0;
      log.scrolls.length = 0;
    },
  };
}

const fake = fakeWindow();
let nav: Navigation;
let previous: PropertyDescriptor | undefined;

describe("navigation", () => {
  beforeAll(async () => {
    // The module reads the window when it loads, so the fake is in place first.
    previous = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "window", {
      value: fake.window,
      configurable: true,
      writable: true,
    });
    nav = await import("../../../src/client/lib/navigation.ts");
  });

  afterAll(() => {
    if (previous) Object.defineProperty(globalThis, "window", previous);
    else Reflect.deleteProperty(globalThis, "window");
  });

  beforeEach(() => {
    fake.popTo("/epics/a");
    fake.clear();
  });

  test("a new path pushes the page and scrolls to the top", () => {
    nav.navigate("/epics/b");
    expect(fake.log.history).toEqual(["push /epics/b"]);
    expect(nav.currentPath()).toBe("/epics/b");
    expect(fake.log.scrolls).toEqual([[0, 0]]);
  });

  test("a change of only the query pushes, keeps the path, and does not scroll", () => {
    nav.navigate("/epics/a?node=issue:43");
    expect(fake.log.history).toEqual(["push /epics/a?node=issue:43"]);
    expect(nav.currentPath()).toBe("/epics/a");
    expect(nav.currentSearch()).toBe("?node=issue:43");
    expect(fake.log.scrolls).toEqual([]);
  });

  test("the same path and query does nothing", () => {
    fake.popTo("/epics/a?node=issue:43");
    fake.clear();
    nav.navigate("/epics/a?node=issue:43");
    expect(fake.log.history).toEqual([]);
    expect(fake.log.scrolls).toEqual([]);
  });

  test("slashes at the start are one slash, and never a host", () => {
    // The server and the routes accept such an address.
    fake.popTo("http://kaiba.test//epics/a/canvas");
    expect(nav.currentPath()).toBe("/epics/a/canvas");
    nav.navigate("//epics/a/canvas");
    expect(fake.log.history).toEqual([]);
    nav.navigate(`${nav.currentPath()}?node=issue:43`, { replace: true });
    expect(fake.log.history).toEqual(["replace /epics/a/canvas?node=issue:43"]);
    expect(nav.currentPath()).toBe("/epics/a/canvas");
    expect(fake.log.scrolls).toEqual([]);
    fake.popTo("http://kaiba.test//epics/a/canvas");
    fake.clear();
    // An address relative to such a page is clean too.
    nav.navigate("?node=issue:44");
    nav.navigate("///epics/b/canvas");
    expect(fake.log.history).toEqual([
      "push /epics/a/canvas?node=issue:44",
      "push /epics/b/canvas",
    ]);
    expect(nav.currentPath()).toBe("/epics/b/canvas");
    expect(fake.log.scrolls).toEqual([[0, 0]]);
  });

  test("replace replaces the entry instead of adding one", () => {
    nav.navigate("/epics/a?node=issue:44", { replace: true });
    expect(fake.log.history).toEqual(["replace /epics/a?node=issue:44"]);
    expect(nav.currentSearch()).toBe("?node=issue:44");
    expect(fake.log.scrolls).toEqual([]);
  });

  test("back and forward update both the path and the query", () => {
    fake.popTo("/epics/b?node=issue:9");
    expect(nav.currentPath()).toBe("/epics/b");
    expect(nav.currentSearch()).toBe("?node=issue:9");
    fake.popTo("/epics/c");
    expect(nav.currentPath()).toBe("/epics/c");
    expect(nav.currentSearch()).toBe("");
    expect(fake.log.history).toEqual([]);
  });

  test("withParam sets, replaces and removes one parameter, and keeps the others", () => {
    expect(nav.withParam("", "node", "issue:43")).toBe("?node=issue:43");
    expect(nav.withParam("?view=x", "node", "issue:43")).toBe("?view=x&node=issue:43");
    expect(nav.withParam("?view=x&node=a", "node", "issue:43")).toBe("?view=x&node=issue:43");
    expect(nav.withParam("?view=x", "node", undefined)).toBe("?view=x");
    expect(nav.withParam("?node=a&view=x", "node", undefined)).toBe("?view=x");
    expect(nav.withParam("?node=a", "node", undefined)).toBe("");
  });

  test("withParam writes the colon of a value readable", () => {
    expect(nav.withParam("", "node", "issue:43")).not.toContain("%3A");
  });
});
