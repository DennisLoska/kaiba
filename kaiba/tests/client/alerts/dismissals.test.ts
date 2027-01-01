import { describe, expect, test } from "bun:test";
import { type Alert, waitAlerts } from "../../../src/client/alerts/alerts.ts";
import { hear, NOTHING_HEARD } from "../../../src/client/alerts/announce.ts";
import {
  type Dismissals,
  isDismissed,
  knownIds,
  loadDismissals,
  openDismissals,
  pruneDismissals,
  saveDismissals,
} from "../../../src/client/alerts/dismissals.ts";
import type { WorldSnapshot } from "../../../src/shared/contracts.ts";
import { circleWorld } from "../gate.ts";
import { later, wait } from "../waits.ts";

const KEY = "kaiba:alerts:dismissed";
const EPIC_ID = "ad74758d-e9c2-5431-b3dd-28daa9d7a79d";

function memory(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

function alert(id: string, signature = "sig"): Alert {
  return { id, source: "epic", severity: "warn", title: "Title", detail: "Detail", signature };
}

function world(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    ts: "2026-01-05T11:15:00.000Z",
    leases: [],
    waits: [],
    capacity: [],
    gpus: null,
    tmp: {
      total_bytes: 100,
      used_bytes: 50,
      used_percent: 50,
      limit_bytes: 80,
      reserved_bytes: 0,
    },
    postgres: "accepting",
    quota: [],
    observed: [],
    agents: [],
    ...overrides,
  };
}

describe("storage", () => {
  test("dismissals survive a reload", () => {
    const store = memory();
    const all: Dismissals = { "epic:example-app-42:a": "critical:Temp disk" };
    saveDismissals(store, all);
    expect(loadDismissals(store)).toEqual(all);
  });

  test("broken JSON loads as nothing", () => {
    for (const text of ["", "null", "[]", "{", "5"]) {
      expect(loadDismissals(memory({ [KEY]: text }))).toEqual({});
    }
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
      expect(loadDismissals(store)).toEqual({});
      expect(() => saveDismissals(store, { a: "sig" })).not.toThrow();
    }
  });

  test("values that are not strings are dropped on load", () => {
    const store = memory({ [KEY]: '{"a":"x","b":5,"c":null,"d":{}}' });
    expect(loadDismissals(store)).toEqual({ a: "x" });
  });

  test("an empty record removes the key", () => {
    const store = memory();
    saveDismissals(store, { a: "x" });
    expect(store.map.has(KEY)).toBe(true);
    saveDismissals(store, {});
    expect(store.map.has(KEY)).toBe(false);
  });
});

describe("the dismissals of a page", () => {
  const add = (id: string) => (all: Dismissals) => ({ ...all, [id]: "sig" });
  const forget = (id: string) => (all: Dismissals) =>
    Object.fromEntries(Object.entries(all).filter(([key]) => key !== id));

  test("a change keeps what another tab dismissed, and does not bring back what it forgot", () => {
    const store = memory();
    const [a, b] = [openDismissals(store), openDismissals(store)];
    a.update(add("a"));
    expect(b.update(add("b"))).toEqual({ a: "sig", b: "sig" });
    a.update(forget("a"));
    expect(b.update(add("c"))).toEqual({ b: "sig", c: "sig" });
    expect(loadDismissals(store)).toEqual({ b: "sig", c: "sig" });
  });

  test("without a storage that works, the page remembers its own", () => {
    const fail = () => {
      throw new Error("denied");
    };
    const works = memory();
    for (const store of [
      undefined,
      { getItem: fail, setItem: fail, removeItem: fail },
      // Full, but it can be read.
      { ...works, setItem: fail },
      { ...works, getItem: fail },
    ]) {
      const page = openDismissals(store);
      page.update(add("a"));
      page.update(add("b"));
      expect(page.update(add("c"))).toEqual({ a: "sig", b: "sig", c: "sig" });
      expect(page.update(forget("b"))).toEqual({ a: "sig", c: "sig" });
    }
  });
});

describe("isDismissed", () => {
  test("is true for the same signature only", () => {
    const all: Dismissals = { a: "sig" };
    expect(isDismissed(all, alert("a", "sig"))).toBe(true);
    expect(isDismissed(all, alert("a", "other"))).toBe(false);
  });

  test("is false for an alert that is not in the record", () => {
    expect(isDismissed({ a: "sig" }, alert("b", "sig"))).toBe(false);
  });
});

describe("pruneDismissals", () => {
  test("forgets an alert that is gone and known", () => {
    const pruned = pruneDismissals({ gone: "sig" }, [], () => true);
    expect(pruned).toEqual({});
  });

  test("keeps an alert that is gone but not known", () => {
    const all: Dismissals = { gone: "sig" };
    expect(pruneDismissals(all, [], () => false)).toEqual({ gone: "sig" });
  });

  test("keeps an alert that is still present", () => {
    const all: Dismissals = { here: "sig" };
    expect(pruneDismissals(all, [alert("here")], () => true)).toEqual({ here: "sig" });
  });

  test("forgets an alert that changed, so it shows when it changes back", () => {
    const all: Dismissals = { "host:postgres": "no-response" };
    const [down, rejecting] = ["no-response", "rejecting"].map((s) => alert("host:postgres", s));
    if (!down || !rejecting) throw new Error("no alerts");
    expect(isDismissed(all, down)).toBe(true);
    const later = pruneDismissals(all, [rejecting], () => true);
    expect(later).toEqual({});
    expect(isDismissed(later, down)).toBe(false);
  });

  test("keeps an alert that looks different where nobody can judge it, as in a replay", () => {
    const all: Dismissals = { here: "now" };
    expect(pruneDismissals(all, [alert("here", "then")], () => false)).toBe(all);
  });

  test("returns the same object when nothing changes", () => {
    const all: Dismissals = { here: "sig", unknown: "sig" };
    expect(pruneDismissals(all, [alert("here")], () => false)).toBe(all);
  });
});

describe("knownIds", () => {
  test("knows the hazards of this epic while live only", () => {
    const live = knownIds({ epicId: "example-app-42", live: true, world: undefined, waitsReady: true, threadsReady: true });
    const replay = knownIds({ epicId: "example-app-42", live: false, world: undefined, waitsReady: true, threadsReady: true });
    expect(live(`epic:example-app-42:${EPIC_ID}`)).toBe(true);
    expect(replay(`epic:example-app-42:${EPIC_ID}`)).toBe(false);
  });

  test("never knows the hazards of another epic, also when the id is a prefix", () => {
    const known = knownIds({ epicId: "example-app-42", live: true, world: undefined, waitsReady: true, threadsReady: true });
    expect(known(`epic:example-app-4:${EPIC_ID}`)).toBe(false);
    const short = knownIds({ epicId: "app-4", live: true, world: undefined, waitsReady: true, threadsReady: true });
    expect(short(`epic:app-42:${EPIC_ID}`)).toBe(false);
    expect(short(`epic:app-4:${EPIC_ID}`)).toBe(true);
  });

  test("a dismissed question stays dismissed until the server has read the threads", () => {
    const QUESTION = "epic:example-app-42:question:issue:45";
    const options = { epicId: "example-app-42", live: true, world: undefined, waitsReady: true };
    const all: Dismissals = { [QUESTION]: "since" };
    expect(pruneDismissals(all, [], knownIds({ ...options, threadsReady: false }))).toBe(all);
    expect(pruneDismissals(all, [], knownIds({ ...options, threadsReady: true }))).toEqual({});
  });

  describe("while the server has not read every session yet", () => {
    const WAIT = "epic:example-app-42:wait:issue:45";
    const options = { epicId: "example-app-42", live: true, world: undefined };
    const unready = knownIds({ ...options, waitsReady: false, threadsReady: true });
    const ready = knownIds({ ...options, waitsReady: true, threadsReady: true });
    const stuck = waitAlerts("example-app-42", [wait({ level: "stuck" })], () => "#45", later(90));

    test("no wait alert is known, and every hazard is", () => {
      expect(unready(WAIT)).toBe(false);
      expect(ready(WAIT)).toBe(true);
      expect(knownIds({ ...options, live: false, waitsReady: true, threadsReady: true })(WAIT)).toBe(false);
      expect(unready(`epic:example-app-42:${EPIC_ID}`)).toBe(true);
    });

    test("a dismissed wait alert stays dismissed over a restart", () => {
      const all: Dismissals = { [WAIT]: stuck[0]?.signature ?? "" };
      const during = pruneDismissals(all, [], unready);
      expect(during).toBe(all);
      expect(pruneDismissals(during, stuck, ready)).toBe(all);
      expect(pruneDismissals(during, [], ready)).toEqual({});
    });

    test("a wait alert is not announced again after a restart", () => {
      const before = hear(NOTHING_HEARD, stuck, ["epic"], ready).heard;
      const during = hear(before, [], ["epic"], unready);
      expect(during.isAnyGone).toBe(false);
      expect(hear(during.heard, stuck, ["epic"], ready).fresh).toEqual([]);
    });
  });

  test("knows no host alert without a world", () => {
    const known = knownIds({ epicId: "example-app-42", live: true, world: undefined, waitsReady: true, threadsReady: true });
    expect(known("host:tmp")).toBe(false);
    expect(known("host:quota:example-large")).toBe(false);
  });

  test("knows temp space only when it is not null", () => {
    const withTmp = knownIds({ epicId: "e", live: true, world: world(), waitsReady: true, threadsReady: true });
    const noTmp = knownIds({ epicId: "e", live: true, world: world({ tmp: null }), waitsReady: true, threadsReady: true });
    expect(withTmp("host:tmp")).toBe(true);
    expect(noTmp("host:tmp")).toBe(false);
  });

  test("knows postgres only when it is not unknown", () => {
    const known = knownIds({ epicId: "e", live: true, world: world({ postgres: "accepting" }), waitsReady: true, threadsReady: true });
    const unknown = knownIds({ epicId: "e", live: true, world: world({ postgres: "unknown" }), waitsReady: true, threadsReady: true });
    expect(known("host:postgres")).toBe(true);
    expect(unknown("host:postgres")).toBe(false);
  });

  test("knows every quota pool once a world arrived", () => {
    const known = knownIds({ epicId: "e", live: true, world: world(), waitsReady: true, threadsReady: true });
    expect(known("host:quota:example-large")).toBe(true);
    expect(known("host:quota:example-other")).toBe(true);
  });

  test("cannot tell whether a wait is too long while it is part of a circle", () => {
    const known = knownIds({ epicId: "e", live: true, world: circleWorld(), waitsReady: true, threadsReady: true });
    expect(known("host:starved:a")).toBe(false);
    expect(known("host:starved:b")).toBe(false);
    expect(known("host:starved:c")).toBe(true);
    expect(known("host:deadlock:a")).toBe(true);
  });
});
