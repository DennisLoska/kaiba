import { describe, expect, test } from "bun:test";
import {
  capacityGauges,
  classLabel,
  formatObserved,
  latestWorld,
  leaseClock,
  leaseKey,
  quotaState,
  serverTime,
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
  test("has a gauge for every class, and uses observed GPU device names when present", () => {
    expect(capacityGauges(world.capacity, world.observed)).toEqual([
      gauge("emulators", "Android emulators", null, 1, 3),
      gauge("heavy-tmp-db", "Heavy temp databases", null, 1, 2),
      gauge("gpu-lmstudio", "Example AMD GPU", null, 1, 1),
      gauge("gpu-nvidia", "Example NVIDIA GPU", null, 0, 1),
      gauge("repo-release:example/app", "Release lock", "example/app", 1, 1),
      { key: "repo-migration", label: "Migration lock", scope: null, state: "idle" },
    ]);
  });

  test("falls back to AMD GPU and NVIDIA GPU when observed device is null or absent", () => {
    expect(classLabel("gpu-lmstudio")).toBe("AMD GPU");
    expect(classLabel("gpu-nvidia")).toBe("NVIDIA GPU");
    expect(
      classLabel("gpu-lmstudio", [{ class: "gpu-lmstudio", device: null, names: [] }]),
    ).toBe("AMD GPU");
    expect(
      classLabel("gpu-nvidia", [{ class: "gpu-nvidia", device: null, names: [] }]),
    ).toBe("NVIDIA GPU");
    expect(
      classLabel("gpu-lmstudio", [
        { class: "gpu-lmstudio", device: "AMD Radeon 8060S", names: [] },
      ]),
    ).toBe("AMD Radeon 8060S");
    expect(
      classLabel("gpu-nvidia", [
        { class: "gpu-nvidia", device: "NVIDIA GeForce RTX 5090", names: [] },
      ]),
    ).toBe("NVIDIA GeForce RTX 5090");
    expect(capacityGauges(world.capacity).map(({ key, label }) => [key, label])).toEqual([
      ["emulators", "Android emulators"],
      ["heavy-tmp-db", "Heavy temp databases"],
      ["gpu-lmstudio", "AMD GPU"],
      ["gpu-nvidia", "NVIDIA GPU"],
      ["repo-release:example/app", "Release lock"],
      ["repo-migration", "Migration lock"],
    ]);
  });

  test("a class that the server did not report is unknown, not zero", () => {
    expect(capacityGauges([]).map(({ key, state }) => [key, state])).toEqual([
      ["emulators", "unknown"],
      ["heavy-tmp-db", "unknown"],
      ["gpu-lmstudio", "unknown"],
      ["gpu-nvidia", "unknown"],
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

describe("observed usage formatting", () => {
  test("distinguishes unknown, empty, running with lease, and running without a lease", () => {
    expect(formatObserved({ class: "gpu-nvidia", device: null, names: null }, 0)).toEqual({
      text: "Use unknown",
      unleased: false,
    });
    expect(formatObserved({ class: "gpu-nvidia", device: null, names: [] }, 0)).toEqual({
      text: "Nothing running",
      unleased: false,
    });
    expect(
      formatObserved({ class: "gpu-nvidia", device: null, names: ["comfy-ui", "voicebox"] }, 1),
    ).toEqual({
      text: "Running: comfy-ui, voicebox",
      unleased: false,
    });
    expect(
      formatObserved({ class: "gpu-nvidia", device: null, names: ["comfy-ui", "voicebox"] }, 0),
    ).toEqual({
      text: "Running without a lease: comfy-ui, voicebox",
      unleased: true,
    });
  });

  test("does not mark running workloads unleased when capacity is unknown", () => {
    expect(
      formatObserved({ class: "gpu-nvidia", device: null, names: ["comfy-ui", "voicebox"] }, null),
    ).toEqual({
      text: "Running: comfy-ui, voicebox",
      unleased: false,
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
    expect(usageLines(available, now)).toEqual([
      "5h limit: 42% used, resets in 2h 00m",
      "7d limit: 64% used, resets in 3d 0h",
    ]);
    expect(usageLines(available, now + 2 * 3_600_000)).toEqual([
      "7d limit: 64% used, resets in 2d 22h",
    ]);
  });

  test("says when no current limit is reported", () => {
    expect(usageLines(exhausted, now)).toEqual(["Usage not reported"]);
    expect(usageLines({ ...exhausted, usage: [] }, now)).toEqual(["Usage not reported"]);
    expect(usageLines(available, Date.parse("2026-02-01T00:00:00.000Z"))).toEqual([
      "Usage not reported",
    ]);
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
