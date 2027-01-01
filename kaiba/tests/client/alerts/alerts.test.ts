import { describe, expect, test } from "bun:test";
import {
  type Alert,
  epicAlerts,
  hostAlerts,
  sortAlerts,
  questionAlerts,
  waitAlerts,
} from "../../../src/client/alerts/alerts.ts";
import type { Blocker } from "../../../src/shared/health.ts";
import type { Hazard, WorldQuota, WorldSnapshot } from "../../../src/shared/contracts.ts";
import { aLease, circleWorld, gateWait, hostWorld, minutesAgo } from "../gate.ts";
import { later, wait } from "../waits.ts";

const NOW = Date.parse("2026-01-05T11:15:00.000Z");
const ids = (alerts: readonly Alert[]) => alerts.map(({ id }) => id);

function world(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    ts: "2026-01-05T11:15:00.000Z",
    leases: [],
    waits: [],
    capacity: [],
    gpus: null,
    tmp: tmp(50),
    postgres: "accepting",
    quota: [],
    observed: [],
    agents: [],
    ...overrides,
  };
}

function tmp(usedPercent: number): WorldSnapshot["tmp"] {
  return {
    total_bytes: 100,
    used_bytes: usedPercent,
    used_percent: usedPercent,
    limit_bytes: 80,
    reserved_bytes: 0,
  };
}

function quota(pool: string, overrides: Partial<WorldQuota> = {}): WorldQuota {
  return {
    pool,
    provider: "example",
    exhausted_at: null,
    retry_after: null,
    note: "",
    state: "available",
    ...overrides,
  };
}

const exhausted = (retryAfter: string): WorldQuota =>
  quota("example-large", {
    state: "exhausted",
    exhausted_at: "2026-01-05T10:30:00.000Z",
    retry_after: retryAfter,
    note: "Usage limit reached",
  });

function hazard(overrides: Partial<Hazard> = {}): Hazard {
  return {
    v: 1,
    hazard_id: "ad74758d-e9c2-5431-b3dd-28daa9d7a79d",
    epic_id: "example-app-42",
    ts: "2026-01-05T10:03:04.192Z",
    category: "disk-pressure",
    severity: "critical",
    status: "open",
    node: "issue:43",
    summary: "Temp disk is 91% full",
    evidence: {},
    mitigation: null,
    ...overrides,
  };
}

function alert(id: string, overrides: Partial<Alert> = {}): Alert {
  return {
    id,
    source: "epic",
    severity: "warn",
    title: "Title",
    detail: "Detail",
    signature: "sig",
    ...overrides,
  };
}

describe("epic alerts", () => {
  test("come from the open hazards only", () => {
    const open = hazard();
    const resolved = hazard({ hazard_id: "d57e44b4-c7ae-5e25-9136-b66171e133d0", status: "resolved" });
    expect(ids(epicAlerts("example-app-42", [open, resolved]))).toEqual([
      "epic:example-app-42:ad74758d-e9c2-5431-b3dd-28daa9d7a79d",
    ]);
  });

  test("carry the severity, the summary as title, and the node", () => {
    const [raised] = epicAlerts("example-app-42", [hazard()]);
    expect(raised).toMatchObject({
      source: "epic",
      severity: "critical",
      title: "Temp disk is 91% full",
      node: "issue:43",
    });
  });

  test("the signature changes with the severity or the summary", () => {
    const [base] = epicAlerts("example-app-42", [hazard()]);
    const [worse] = epicAlerts("example-app-42", [hazard({ severity: "error" })]);
    const [moved] = epicAlerts("example-app-42", [hazard({ summary: "Temp disk is 96% full" })]);
    expect(base?.signature).not.toBe(worse?.signature);
    expect(base?.signature).not.toBe(moved?.signature);
  });
});

describe("wait alerts", () => {
  const nameOf = (id: string) => (id === "issue:45" ? "#45" : undefined);
  const raise = (change: Parameters<typeof wait>[0], now = later(70)) =>
    waitAlerts("example-app-42", [wait(change)], nameOf, now);

  test("come from long waits and stuck nodes only", () => {
    expect(raise({ level: "waiting" })).toEqual([]);
    expect(raise({ level: "warning" })).toMatchObject([
      { id: "epic:example-app-42:wait:issue:45", source: "epic", severity: "warn", node: "issue:45" },
    ]);
    expect(raise({ level: "stuck" })).toMatchObject([
      { id: "epic:example-app-42:wait:issue:45", severity: "error" },
    ]);
  });

  test("say which node, for what, and for how long nothing happened", () => {
    const quiet = { last_activity_at: new Date(later(5)).toISOString() };
    expect(raise({ level: "stuck", ...quiet })).toMatchObject([
      { title: "#45 is stuck", detail: "Waits for Council round 2, quiet for 1h 05m" },
    ]);
    expect(raise({ level: "warning", ...quiet })[0]?.title).toBe("#45 has been waiting a while");
    expect(raise({ level: "stuck", node: "scout:1" })[0]?.title).toBe("scout:1 is stuck");
  });

  test("only the detail changes with time", () => {
    const [now] = raise({ level: "stuck" });
    const [afterwards] = raise({ level: "stuck" }, later(90));
    expect(afterwards?.detail).not.toBe(now?.detail);
    expect({ ...afterwards, detail: "" }).toEqual({ ...now, detail: "" } as Alert);
  });

  test("the signature changes with the level and with the wait", () => {
    const signature = (change: Parameters<typeof wait>[0]) => raise(change)[0]?.signature;
    const before = signature({ level: "warning" });
    expect(signature({ level: "stuck" })).not.toBe(before);
    expect(signature({ level: "warning", id: "event:40" })).not.toBe(before);
    expect(signature({ level: "warning", agents: 2, since: "2026-01-05T09:00:00.000Z" })).toBe(before);
  });
});

describe("host alerts", () => {
  const ofTmp = (percent: number, before: readonly Pick<Alert, "id" | "signature">[] = []) =>
    hostAlerts(world({ tmp: tmp(percent) }), NOW, before).find(({ id }) => id === "host:tmp");

  test("temp space warns from 70 percent on, and is critical from 80 on", () => {
    expect(ofTmp(69.9)).toBeUndefined();
    expect(ofTmp(70)).toMatchObject({ severity: "warn", title: "Temp space is filling up" });
    expect(ofTmp(80)).toMatchObject({
      source: "host",
      severity: "critical",
      title: "Temp space is almost full",
    });
    expect(ofTmp(80)?.detail).toContain("80");
  });

  test("temp space keeps its level until it is 5 points below the start of it", () => {
    const critical = hostAlerts(world({ tmp: tmp(80) }), NOW, []);
    expect(ofTmp(75, critical)?.severity).toBe("critical");
    expect(ofTmp(74.9, critical)?.severity).toBe("warn");
    expect(ofTmp(64.9, critical)).toBeUndefined();
  });

  test("what was dismissed before a reload says the level, too", () => {
    const signatureAt = (percent: number) => ofTmp(percent)?.signature ?? "";
    expect(signatureAt(70)).not.toBe(signatureAt(80));
    const dismissed = (percent: number) => [{ id: "host:tmp", signature: signatureAt(percent) }];
    expect(ofTmp(66, dismissed(70))?.severity).toBe("warn");
    expect(ofTmp(76, dismissed(70))?.severity).toBe("warn");
    expect(ofTmp(76, dismissed(80))?.severity).toBe("critical");
    // From a version with other levels.
    expect(ofTmp(66, [{ id: "host:tmp", signature: "full" }])).toBeUndefined();
  });

  test("unknown temp space raises nothing", () => {
    expect(ids(hostAlerts(world({ tmp: null }), NOW, []))).not.toContain("host:tmp");
  });

  test("postgres is judged by each of its values", () => {
    const down = hostAlerts(world({ postgres: "no-response" }), NOW, []);
    expect(down).toMatchObject([
      { id: "host:postgres", severity: "critical", title: "Postgres is down" },
    ]);
    const rejecting = hostAlerts(world({ postgres: "rejecting" }), NOW, []);
    expect(rejecting).toMatchObject([
      { id: "host:postgres", severity: "warn", title: "Postgres rejects connections" },
    ]);
    expect(ids(hostAlerts(world({ postgres: "accepting" }), NOW, []))).not.toContain(
      "host:postgres",
    );
    expect(ids(hostAlerts(world({ postgres: "unknown" }), NOW, []))).not.toContain(
      "host:postgres",
    );
  });

  test("an exhausted quota pool raises a warning that names the pool and note", () => {
    const pool = exhausted("2026-01-05T15:30:00.000Z");
    const [raised] = hostAlerts(world({ quota: [pool] }), NOW, []);
    expect(raised).toMatchObject({
      id: "host:quota:example-large",
      source: "host",
      severity: "warn",
    });
    expect(raised?.detail).toContain("Usage limit reached");
  });

  test("a quota pool whose retry time has passed raises nothing", () => {
    const past = exhausted("2026-01-05T11:00:00.000Z");
    expect(ids(hostAlerts(world({ quota: [past] }), NOW, []))).toEqual([]);
  });

  test("recovered and available quota pools raise nothing", () => {
    const recovered = quota("example-small", {
      state: "recovered",
      exhausted_at: "2026-01-05T05:45:00.000Z",
      retry_after: "2026-01-05T15:45:00.000Z",
      note: "Usage limit reached",
    });
    const available = quota("example-steady");
    expect(ids(hostAlerts(world({ quota: [recovered, available] }), NOW, []))).toEqual([]);
  });

  test("the signature of a quota changes with its exhausted_at", () => {
    const first = exhausted("2026-01-05T15:30:00.000Z");
    const second = { ...first, exhausted_at: "2026-01-05T12:00:00.000Z" };
    const [a] = hostAlerts(world({ quota: [first] }), NOW, []);
    const [b] = hostAlerts(world({ quota: [second] }), NOW, []);
    expect(a?.signature).not.toBe(b?.signature);
  });

  test("the signature stays the same while the detail changes with time", () => {
    const pool = [exhausted("2026-01-05T15:30:00.000Z")];
    const [now] = hostAlerts(world({ quota: pool }), NOW, []);
    const [later] = hostAlerts(world({ quota: pool }), NOW + 60_000, []);
    expect(later?.signature).toBe(now?.signature);
  });
});

describe("alerts about the gate", () => {
  const raise = (snapshot: WorldSnapshot, now = NOW, before: Parameters<typeof hostAlerts>[2] = []) =>
    hostAlerts(snapshot, now, before);
  const MINUTE = 60_000;
  const waitFor = (minutes: number, holders = ["x"]) =>
    hostWorld({ waits: [gateWait("a", aLease(), holders, { since: minutesAgo(minutes) })] });

  test("a circle is critical once it is there for 2 minutes, and says what to release", () => {
    expect(raise(circleWorld({ a: 1.9 }))).toEqual([]);
    expect(raise(circleWorld({ a: 2 }))).toEqual([
      {
        id: "host:deadlock:a",
        source: "host",
        severity: "critical",
        title: "a has to release example-chat",
        detail: "Agents wait for each other for 2m: a and b",
        path: "/world",
        ts: minutesAgo(2),
        signature: minutesAgo(2),
      },
    ]);
    // It takes both of them, and the other one came later.
    expect(raise(circleWorld({ a: 10, b: 1 }))).toEqual([]);
  });

  test("a wait is a warning after 30 minutes", () => {
    expect(raise(waitFor(29.9))).toEqual([]);
    expect(raise(waitFor(30))).toEqual([
      {
        id: "host:starved:a",
        source: "host",
        severity: "warn",
        title: "a has been waiting a while for the release lock of example/app",
        detail: "Waits for 30m, held by x",
        path: "/world",
        ts: minutesAgo(30),
        signature: minutesAgo(30),
      },
    ]);
    expect(raise(waitFor(45, []))[0]?.detail).toBe("Waits for 45m. Free now, the agent will ask again");
  });

  test("no wait of a circle gets both, and who waits behind it is still warned about", () => {
    const world = circleWorld({ a: 40, b: 50 });
    world.waits.push(gateWait("c", aLease(), ["b"], { since: minutesAgo(35) }));
    expect(ids(raise(world))).toEqual(["host:deadlock:a", "host:starved:c"]);
    // Also in the first 2 minutes of the circle.
    expect(ids(raise(circleWorld({ a: 1, b: 50 })))).toEqual([]);
  });

  test("only the detail changes with time", () => {
    for (const world of [circleWorld(), waitFor(31)]) {
      const [first] = raise(world);
      const [second] = raise(world, NOW + 5 * MINUTE);
      expect(second?.detail).not.toBe(first?.detail);
      expect({ ...second, detail: "" }).toEqual({ ...first, detail: "" } as Alert);
    }
  });

  test("a clock that goes back a second ends nothing", () => {
    for (const world of [circleWorld({ a: 2 }), waitFor(30)]) {
      const raised = raise(world);
      expect(raised).toHaveLength(1);
      expect(ids(raise(world, NOW - 1_000, raised))).toEqual(ids(raised));
      expect(raise(world, NOW - 1_000, [{ id: raised[0]?.id ?? "", signature: "older" }])).toEqual([]);
    }
  });

  test("a new wait for the same thing is another trouble", () => {
    expect(raise(waitFor(31))[0]?.signature).not.toBe(raise(waitFor(32))[0]?.signature);
  });
});

describe("sorting", () => {
  test("the most severe comes first", () => {
    const sorted = sortAlerts([
      alert("warn", { severity: "warn" }),
      alert("critical", { severity: "critical" }),
      alert("error", { severity: "error" }),
    ]);
    expect(ids(sorted)).toEqual(["critical", "error", "warn"]);
  });

  test("epic alerts come before host alerts of the same severity", () => {
    const sorted = sortAlerts([
      alert("host", { source: "host", severity: "warn" }),
      alert("epic", { source: "epic", severity: "warn" }),
    ]);
    expect(ids(sorted)).toEqual(["epic", "host"]);
  });

  test("the newest comes first within a source and severity", () => {
    const sorted = sortAlerts([
      alert("older", { ts: "2026-01-05T10:00:00.000Z" }),
      alert("newer", { ts: "2026-01-05T11:00:00.000Z" }),
    ]);
    expect(ids(sorted)).toEqual(["newer", "older"]);
  });
});

describe("questions", () => {
  const ask = (node: string | null, kind: Blocker["kind"] = "question"): Blocker => ({
    id: `${kind}:${node ?? "coordinator"}:1`,
    node,
    kind,
    since: "2026-01-05T10:00:00.000Z",
    summary: "Which store?",
  });
  const names = (id: string) => (id === "issue:45" ? "#45" : undefined);

  test("are alerts that lead to an answer, and nothing else that stands in the way is", () => {
    const alerts = questionAlerts("example-app-42", [ask("issue:45"), ask("issue:44", "blocked")], names, undefined);
    expect(alerts).toEqual([
      {
        id: "epic:example-app-42:question:issue:45",
        source: "epic",
        severity: "warn",
        title: "#45 has a question",
        detail: "Which store?",
        node: "issue:45",
        question: { url: undefined },
        ts: "2026-01-05T10:00:00.000Z",
        signature: "question:issue:45:1",
      },
    ]);
  });

  test("of the coordinator lead to its thread", () => {
    const [alert] = questionAlerts("example-app-42", [ask(null)], names, "t3-thread://v2/example/1");
    expect(alert?.title).toBe("The coordinator has a question");
    expect(alert?.node).toBeUndefined();
    expect(alert?.question).toEqual({ url: "t3-thread://v2/example/1" });
  });
});
