import { describe, expect, test } from "bun:test";
import {
  capacityGauges,
  classLabel,
  deviceAge,
  latestWorld,
  leaseClock,
  leaseKey,
  leaseSubject,
  quotaState,
  serverTime,
  UNHELD_TEXTS,
  usageLines,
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
  test("has a gauge for every class that is counted, so none for temp databases", () => {
    expect(classLabel("emulators")).toBe("Android emulators");
    expect(capacityGauges(world.capacity)).toEqual([
      gauge("emulators", "Android emulators", null, 2, 3),
      gauge("repo-release:example/app", "Release lock", "example/app", 1, 1),
      { key: "repo-migration", label: "Migration lock", scope: null, state: "idle" },
    ]);
  });

  test("a class that the server did not report is unknown, not zero", () => {
    expect(capacityGauges([]).map(({ key, state }) => [key, state])).toEqual([
      ["emulators", "unknown"],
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

describe("what a lease is for", () => {
  test("is the device of an emulator and the size of a temp database", () => {
    expect(leaseSubject(lease("emulators"))).toBe("emulator-5556");
    expect(leaseSubject(lease("heavy-tmp-db"))).toBe("2.0 GiB");
    expect(leaseSubject(lease("repo-release"))).toBeNull();
    expect(leaseSubject({ ...lease("emulators"), device: null })).toBeNull();
  });
});

describe("running emulators", () => {
  const started = "2026-01-05T11:06:00.000Z";
  const after = (ms: number) => deviceAge(started, Date.parse(started) + ms);

  test("show how long they have been up, on the clock of the server", () => {
    expect(after(9 * 60_000)).toBe("up 9m 00s");
    expect(after((9 * 24 + 2) * 3_600_000 + 15 * 60_000)).toBe("up 9d 2h");
    // The clock of the server can be behind the start by a moment.
    expect(after(-1_000)).toBe("up 0m 00s");
    expect(deviceAge(null, now)).toBe("age unknown");
  });

  test("say why nobody holds them", () => {
    expect(UNHELD_TEXTS).toEqual({
      "no-lease":
        "No lease names it. It was started outside the gate, or left running after its lease was released or reaped.",
      expired: "Its lease expired while it kept running.",
      "holder-gone": "Left behind: the process that held it is gone.",
      unclear: "Holder unclear. A lease is held that does not say for which device.",
    });
  });
});

describe("model quota", () => {
  const [exhausted, recovered, available] = world.quota;
  if (!exhausted?.retry_after || !recovered || !available) {
    throw new Error("The fixture has a pool in every state");
  }

  test("an exhausted pool is back on time, before the server says so", () => {
    const back = Date.parse(exhausted.retry_after as string);
    expect(quotaState(exhausted, back - 1)).toBe("exhausted");
    expect(quotaState(exhausted, back)).toBe("recovered");
    expect(quotaState(recovered, 0)).toBe("recovered");
    expect(quotaState(available, back)).toBe("available");
  });

  test("shows each reported limit until its window resets", () => {
    const week = { window: "7d limit", usedPercent: 63.5 };
    expect(usageLines(available, now)).toEqual([
      { window: "5h limit", usedPercent: 42, text: "42% used, resets in 2h 00m" },
      { ...week, text: "64% used, resets in 3d 0h" },
    ]);
    expect(usageLines(available, now + 2 * 3_600_000)).toEqual([
      { ...week, text: "64% used, resets in 2d 22h" },
    ]);
  });

  test("has no line when no current limit is reported", () => {
    expect(usageLines(exhausted, now)).toEqual([]);
    expect(usageLines({ ...exhausted, usage: [] }, now)).toEqual([]);
    expect(usageLines(available, Date.parse("2026-02-01T00:00:00.000Z"))).toEqual([]);
  });
});

describe("the received world", () => {
  const first = { snapshot: world, receivedAt: 1_000 };
  const later = { snapshot: { ...world, ts: "2026-01-05T11:15:01.000Z" }, receivedAt: 500 };

  test("is the newer snapshot, whichever arrives first", () => {
    expect(latestWorld(first, later)).toBe(later);
    expect(latestWorld(later, first)).toBe(later);
    expect(latestWorld(undefined, first)).toBe(first);
    expect(latestWorld(undefined, undefined)).toBeUndefined();
  });

  test("does not become younger when the same snapshot arrives again", () => {
    const again = { ...first, receivedAt: 60_000 };
    expect(latestWorld(first, again)).toBe(first);
    expect(latestWorld(again, first)).toBe(first);
  });

  test("tells the time of the server from the moment it arrived", () => {
    expect(serverTime(first, 1_000)).toBe(now);
    expect(serverTime(first, 21_000)).toBe(now + 20_000);
    // The clock of the page ticks once per second, so it can be behind.
    expect(serverTime(first, 400)).toBe(now);
  });
});
