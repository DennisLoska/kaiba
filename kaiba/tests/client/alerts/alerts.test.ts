import { describe, expect, test } from "bun:test";
import {
  type Alert,
  epicAlerts,
  hostAlerts,
  sortAlerts,
} from "../../../src/client/alerts/alerts.ts";
import type { Hazard, WorldQuota, WorldSnapshot } from "../../../src/shared/contracts.ts";

const NOW = Date.parse("2026-01-05T11:15:00.000Z");
const ids = (alerts: readonly Alert[]) => alerts.map(({ id }) => id);

function world(overrides: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    ts: "2026-01-05T11:15:00.000Z",
    leases: [],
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

describe("host alerts", () => {
  test("temp space is raised from 90 percent on", () => {
    expect(ids(hostAlerts(world({ tmp: tmp(89.9) }), NOW, []))).not.toContain("host:tmp");
    const [raised] = hostAlerts(world({ tmp: tmp(90) }), NOW, []);
    expect(raised).toMatchObject({ id: "host:tmp", source: "host", severity: "critical" });
    expect(raised?.detail).toContain("90");
  });

  test("temp space stays raised until it is below 85 percent", () => {
    const raised = hostAlerts(world({ tmp: tmp(90) }), NOW, []);
    expect(ids(hostAlerts(world({ tmp: tmp(86) }), NOW, raised))).toContain("host:tmp");
    expect(ids(hostAlerts(world({ tmp: tmp(84.9) }), NOW, raised))).not.toContain("host:tmp");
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
