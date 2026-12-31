import { describe, expect, test } from "bun:test";
import {
  capacityGauges,
  latestWorld,
  leaseClock,
  leaseKey,
} from "../../../src/client/dashboard/world.ts";
import type { WorldLease, WorldSnapshot } from "../../../src/shared/contracts.ts";
import { FIXTURES, readJson } from "../../fixtures.ts";

const world = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;
const now = Date.parse(world.ts);
const lease = (leaseClass: string) =>
  world.leases.find((item) => item.class === leaseClass) as WorldLease;

describe("leases", () => {
  test("count down on the clock of the server", () => {
    expect(leaseClock(lease("heavy-tmp-db"), now)).toEqual({
      stale: false,
      remainingMs: 17 * 60_000,
      share: 17 / 30,
    });
  });

  test("are stale from the moment they expire, before the server says so", () => {
    const held = lease("heavy-tmp-db");
    const end = Date.parse(held.expires_at);
    expect(leaseClock(held, end - 1).stale).toBe(false);
    expect(leaseClock(held, end)).toEqual({ stale: true, remainingMs: 0, share: 0 });
  });

  test("can be stale with time left, when their process is gone", () => {
    expect(leaseClock({ ...lease("emulators"), stale: true }, now)).toMatchObject({ stale: true });
  });

  test("keep their key when renewed, and differ by owner and epic", () => {
    const held = lease("repo-release");
    expect(leaseKey({ ...held, expires_at: "2027-01-01T00:00:00.000Z" })).toBe(leaseKey(held));
    expect(new Set(world.leases.map(leaseKey)).size).toBe(world.leases.length);
    expect(leaseKey({ ...held, epic_id: null })).not.toBe(leaseKey(held));
  });
});

describe("capacity", () => {
  test("has a gauge for every class, and for every repo with a lease", () => {
    expect(capacityGauges(world.capacity)).toEqual([
      gauge("emulators", "Android emulators", null, 1, 2),
      gauge("heavy-tmp-db", "Heavy temp databases", null, 1, 2),
      gauge("gpu-lmstudio", "LM Studio GPU", null, 1, 1),
      gauge("repo-release:example/app", "Release lock", "example/app", 1, 1),
      { key: "repo-migration", label: "Migration lock", scope: null, state: "idle" },
    ]);
  });

  test("a class that the server did not report is unknown, not zero", () => {
    expect(capacityGauges([]).map(({ key, state }) => [key, state])).toEqual([
      ["emulators", "unknown"],
      ["heavy-tmp-db", "unknown"],
      ["gpu-lmstudio", "unknown"],
      ["repo-release", "idle"],
      ["repo-migration", "idle"],
    ]);
  });

  test("more used than there are leaves none free", () => {
    const [emulators] = capacityGauges([{ class: "emulators", used: 3, total: 2 }]);
    expect(emulators).toMatchObject({ used: 3, total: 2, free: 0 });
  });

  function gauge(key: string, label: string, scope: string | null, used: number, total: number) {
    return { key, label, scope, state: "known", used, total, free: total - used } as const;
  }
});

test("the newer snapshot wins, whichever arrives first", () => {
  const later = { ...world, ts: "2026-01-05T11:15:01.000Z" };
  expect(latestWorld(world, later)).toBe(later);
  expect(latestWorld(later, world)).toBe(later);
  expect(latestWorld(undefined, world)).toBe(world);
  expect(latestWorld(undefined, undefined)).toBeUndefined();
});
