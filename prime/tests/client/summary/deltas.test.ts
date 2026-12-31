import { describe, expect, test } from "bun:test";
import {
  compareDelta,
  formatAmount,
  formatChange,
  formatPercent,
} from "../../../src/client/summary/deltas.ts";
import type { ExecutiveSummary, SummaryDelta } from "../../../src/shared/contracts.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";

const delta = (before: number, after: number, better: SummaryDelta["better"] = "lower") =>
  compareDelta({ metric: "x", before, after, unit: null, better });

describe("compareDelta", () => {
  test("judges the golden epic, including what got worse", async () => {
    const { deltas } = (await readJson(
      `${GOLDEN}/summary/executive-summary.json`,
    )) as ExecutiveSummary;
    expect(deltas.map((item) => [item.metric, compareDelta(item).outcome])).toEqual([
      ["Cold start", "improved"],
      ["Tests", "improved"],
      ["CI time", "worse"],
    ]);
  });

  test("knows no better or worse for a neutral metric, and no change at all", () => {
    expect(delta(1, 2, "neutral").outcome).toBe("changed");
    expect(delta(2, 2, "lower").outcome).toBe("same");
    expect(delta(2, 2, "neutral").outcome).toBe("same");
  });

  test("has no percentage without something to compare with", () => {
    expect(delta(0, 5, "higher")).toMatchObject({ outcome: "improved", change: 5, percent: null });
    expect(delta(-10, -5, "higher").percent).toBe(50);
  });

  test("draws both bars on one scale from zero", () => {
    expect(delta(400, 100)).toMatchObject({
      before: { start: 0, size: 100 },
      after: { start: 0, size: 25 },
    });
    expect(delta(-50, 150)).toMatchObject({
      before: { start: 0, size: 25 },
      after: { start: 25, size: 75 },
    });
    expect(delta(0, 0)).toMatchObject({
      before: { start: 0, size: 0 },
      after: { start: 0, size: 0 },
    });
  });
});

test("numbers have separators, a sign for a change, and their unit", () => {
  expect(formatAmount(2140, "ms")).toBe("2,140 ms");
  expect(formatAmount(99.5, "%")).toBe("99.5%");
  expect(formatAmount(312, null)).toBe("312");
  expect(formatChange(86, null)).toBe("+86");
  expect(formatChange(-1270, "ms")).toBe("-1,270 ms");
  expect(formatChange(0, null)).toBe("0");
  expect(formatPercent(-59.346)).toBe("-59.3%");
  // A small number is not nothing.
  expect(formatAmount(0.004, "s")).toBe("0.004 s");
  expect(formatChange(0.001 - 0.004, "s")).toBe("-0.003 s");
  expect(formatPercent(0.04)).toBe("+0.04%");
  expect(formatAmount(0, null)).toBe("0");
});
