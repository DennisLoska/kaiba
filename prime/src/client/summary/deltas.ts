import type { SummaryDelta } from "../../shared/contracts.ts";

/** `changed` is for a metric where neither direction is better. */
export type Outcome = "improved" | "worse" | "same" | "changed";

export interface Bar {
  /** Both in percent of the width of the chart. */
  start: number;
  size: number;
}

export interface DeltaView {
  outcome: Outcome;
  change: number;
  /** `null` when there is nothing to compare with, because `before` is 0. */
  percent: number | null;
  before: Bar;
  after: Bar;
}

export function compareDelta({ before, after, better }: SummaryDelta): DeltaView {
  const change = after - before;
  // Both bars share one scale that contains zero, so their lengths can be compared.
  const low = Math.min(0, before, after);
  const span = Math.max(0, before, after) - low || 1;
  const bar = (value: number): Bar => ({
    start: ((Math.min(0, value) - low) / span) * 100,
    size: (Math.abs(value) / span) * 100,
  });
  return {
    outcome:
      change === 0
        ? "same"
        : better === "neutral"
          ? "changed"
          : change < 0 === (better === "lower")
            ? "improved"
            : "worse",
    change,
    percent: before === 0 ? null : (change / Math.abs(before)) * 100,
    before: bar(before),
    after: bar(after),
  };
}

const SMALL = { maximumSignificantDigits: 2 } as const;
const plain = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const signed = new Intl.NumberFormat("en", { maximumFractionDigits: 2, signDisplay: "exceptZero" });
const share = new Intl.NumberFormat("en", { maximumFractionDigits: 1, signDisplay: "exceptZero" });
const plainSmall = new Intl.NumberFormat("en", SMALL);
const signedSmall = new Intl.NumberFormat("en", { ...SMALL, signDisplay: "exceptZero" });

/** A small number keeps its first digits. A fixed number of decimals would turn 0.001 into 0. */
const format = (value: number, usual: Intl.NumberFormat, small: Intl.NumberFormat) =>
  (Math.abs(value) < 0.1 ? small : usual).format(value);

const withUnit = (text: string, unit: string | null) =>
  unit === null ? text : unit === "%" ? `${text}%` : `${text} ${unit}`;

export const formatAmount = (value: number, unit: string | null) =>
  withUnit(format(value, plain, plainSmall), unit);
export const formatChange = (value: number, unit: string | null) =>
  withUnit(format(value, signed, signedSmall), unit);
export const formatPercent = (percent: number) => `${format(percent, share, signedSmall)}%`;
