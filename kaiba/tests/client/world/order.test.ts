import { describe, expect, test } from "bun:test";
import {
  agentsTotal,
  bySoonestEnd,
  providerName,
  quotaPools,
} from "../../../src/client/world/order.ts";
import type { WorldLease, WorldQuota, WorldSnapshot } from "../../../src/shared/contracts.ts";
import { FIXTURES, readJson } from "../../fixtures.ts";

const world = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;
const now = Date.parse(world.ts);

describe("leases", () => {
  const lease = (owner: string, minutes: number, stale = false): WorldLease => ({
    ...(world.leases[0] as WorldLease),
    owner,
    stale,
    expires_at: new Date(now + minutes * 60_000).toISOString(),
  });
  const owners = (leases: readonly WorldLease[], at = now) =>
    bySoonestEnd(leases, at).map(({ owner }) => owner);

  test("that are stale come first, then the one that ends next", () => {
    const leases = [lease("late", 60), lease("gone", 30, true), lease("soon", 5), lease("over", -9)];
    expect(owners(leases)).toEqual(["over", "gone", "soon", "late"]);
    expect(leases[0]?.owner).toBe("late");
  });

  test("move up at the moment they expire", () => {
    const leases = [lease("gone", 30, true), lease("soon", 5)];
    expect(owners(leases)).toEqual(["gone", "soon"]);
    expect(owners(leases, now + 5 * 60_000)).toEqual(["soon", "gone"]);
  });
});

describe("model quota", () => {
  const pool = (name: string, change: Partial<WorldQuota> = {}): WorldQuota => ({
    pool: name,
    provider: "codex",
    exhausted_at: null,
    retry_after: null,
    note: "",
    state: "available",
    ...change,
  });
  const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

  test("shows every pool: exhausted, then recovered, then available", () => {
    const pools = quotaPools(
      [
        pool("free-1"),
        pool("back", { state: "recovered", retry_after: at(-60) }),
        pool("late", { state: "exhausted", retry_after: at(600) }),
        pool("free-2"),
        pool("open-end", { state: "exhausted" }),
        pool("soon", { state: "exhausted", retry_after: at(10) }),
      ],
      now,
    );
    expect(pools.map(({ pool, state }) => [pool.pool, state])).toEqual([
      ["soon", "exhausted"],
      ["late", "exhausted"],
      ["open-end", "exhausted"],
      ["back", "recovered"],
      ["free-1", "available"],
      ["free-2", "available"],
    ]);
  });

  test("goes by the time, before the server says that a pool is back", () => {
    const pools = [
      pool("soon", { state: "exhausted", retry_after: at(10) }),
      pool("late", { state: "exhausted", retry_after: at(600) }),
    ];
    expect(quotaPools(pools, now + 10 * 60_000).map(({ pool, state }) => [pool.pool, state])).toEqual(
      [
        ["late", "exhausted"],
        ["soon", "recovered"],
      ],
    );
  });

  test("names the provider, or shows its ID when it is not known", () => {
    expect(providerName("claudeAgent")).toBe("Claude Code");
    expect(providerName("codex")).toBe("Codex");
    expect(providerName("example")).toBe("example");
    expect(providerName("toString")).toBe("toString");
  });
});

describe("running agents", () => {
  test("are counted without the unknown ones, which are named", () => {
    expect(agentsTotal(world.agents)).toEqual({ running: 3, unknown: ["OpenCode"] });
  });

  test("are zero only when that is known of one", () => {
    expect(agentsTotal([{ provider: "codex", running: 0 }])).toEqual({ running: 0, unknown: [] });
    expect(agentsTotal([{ provider: "codex", running: null }])).toEqual({
      running: null,
      unknown: ["Codex"],
    });
    expect(agentsTotal([])).toEqual({ running: null, unknown: [] });
  });
});
