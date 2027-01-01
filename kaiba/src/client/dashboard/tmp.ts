/** Temp space is never full at 100 percent: one user can fill 80 percent of it. */
const CRITICAL_FROM = 80;
const WARNING_FROM = 70;
/** A level ends this far below its start, so writes around a limit do not raise it again and again. */
const SLACK = 5;

export type TmpLevel = "warning" | "critical";

/** `before` is the level until now. Whatever was critical was a warning, too. */
export function tmpLevel(usedPercent: number, before?: TmpLevel): TmpLevel | undefined {
  if (usedPercent >= CRITICAL_FROM - (before === "critical" ? SLACK : 0)) return "critical";
  return usedPercent >= WARNING_FROM - (before ? SLACK : 0) ? "warning" : undefined;
}
