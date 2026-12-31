import { describe, expect, test } from "bun:test";
import {
  cardSize,
  changeLabel,
  holderLabel,
  reservedLabel,
  unclaimedState,
  usedShare,
  workloadSize,
} from "../../../src/client/dashboard/gpu.ts";

const GIB = 1024 ** 3;

describe("usedShare", () => {
  test("returns a ratio between 0 and 1, or null when unknown", () => {
    expect(usedShare(null, 32 * GIB)).toBeNull();
    expect(usedShare(16 * GIB, null)).toBeNull();
    expect(usedShare(16 * GIB, 0)).toBeNull();
    expect(usedShare(16 * GIB, 32 * GIB)).toBe(0.5);
    expect(usedShare(0, 32 * GIB)).toBe(0);
    expect(usedShare(40 * GIB, 32 * GIB)).toBe(1);
    expect(usedShare(-1, 32 * GIB)).toBe(0);
  });
});

describe("workloadSize", () => {
  test("formats size and percent, Unknown for null, and Not loaded for 0", () => {
    expect(workloadSize({ bytes: 16 * GIB }, 32 * GIB)).toBe("16.0 GiB, 50%");
    expect(workloadSize({ bytes: null }, 32 * GIB)).toBe("Unknown");
    expect(workloadSize({ bytes: 0 }, 32 * GIB)).toBe("Not loaded");
  });
});

describe("small and unknown sizes", () => {
  test("a small size does not read as zero", () => {
    expect(workloadSize({ bytes: 1024 }, 32 * GIB)).toBe("<0.1 GiB, <1%");
    expect(workloadSize({ bytes: GIB }, null)).toBe("1.0 GiB");
    expect(reservedLabel(8 * GIB)).toBe("8.0 GiB reserved");
  });

  test("a card says which of its two sizes is unknown", () => {
    const size = (used_bytes: number | null, total_bytes: number | null) =>
      cardSize({ used_bytes, total_bytes });
    expect(size(22 * GIB, 32 * GIB)).toBe("22.0 GiB of 32 GiB");
    expect(size(0, 32 * GIB)).toBe("0.0 GiB of 32 GiB");
    expect(size(null, 32 * GIB)).toBe("Unknown of 32 GiB");
    expect(size(2 * GIB, null)).toBe("2.0 GiB used");
    expect(size(null, null)).toBe("Unknown");
  });
});

describe("holderLabel", () => {
  test("includes epic_id in parentheses when present", () => {
    expect(holderLabel({ owner: "child:43", epic_id: "example-app-42" })).toBe(
      "child:43 (example-app-42)",
    );
    expect(holderLabel({ owner: "example-batch", epic_id: null })).toBe("example-batch");
  });
});

describe("changeLabel", () => {
  test("formats pending and held states with plain-language reasons", () => {
    expect(
      changeLabel({
        owner: "coordinator",
        epic_id: "example-app-42",
        state: "pending",
        reason: "reconfigure",
        note: "Needs a longer context",
      }),
    ).toBe("Change requested by coordinator (example-app-42): other settings");

    expect(
      changeLabel({
        owner: "coordinator",
        epic_id: null,
        state: "held",
        reason: "no-room",
        note: "freeing memory",
      }),
    ).toBe("Being changed by coordinator: not enough room");

    expect(
      changeLabel({
        owner: "child:44",
        epic_id: "example-app-42",
        state: "pending",
        reason: "wedged",
        note: "not answering",
      }),
    ).toBe("Change requested by child:44 (example-app-42): not responding");
  });
});

describe("unclaimedState", () => {
  const use = { owner: "child:43", epic_id: null, changed: null };
  const change = (state: "pending" | "held") =>
    ({ owner: "child:44", epic_id: null, state, reason: "no-room", note: "x" }) as const;

  test("warns only about work without a claim", () => {
    const free = { uses: [], change: null };
    expect(unclaimedState({ ...free, activity: "active" })).toBe("active");
    expect(unclaimedState({ ...free, activity: "idle" })).toBe("idle");
    expect(unclaimedState({ ...free, activity: null })).toBe("unknown");
    for (const activity of ["active", "idle", null] as const) {
      expect(unclaimedState({ activity, uses: [use], change: null })).toBeNull();
      expect(unclaimedState({ activity, uses: [], change: change("held") })).toBeNull();
    }
  });

  test("a change that is only requested does not explain the work", () => {
    expect(unclaimedState({ activity: "active", uses: [], change: change("pending") })).toBe("active");
    expect(unclaimedState({ activity: "idle", uses: [], change: change("pending") })).toBeNull();
    expect(unclaimedState({ activity: null, uses: [], change: change("pending") })).toBeNull();
  });
});
