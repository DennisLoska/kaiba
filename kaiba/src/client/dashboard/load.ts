/** How bad a load is. Always shown with an icon or a word, never with its color alone. */
export type LoadLevel = "warning" | "critical";

const CRITICAL_FROM = 90;
const WARNING_FROM = 75;

/** The limits of the hardware cards of @pelen/kit, so a number has the same color wherever it is. */
export function loadLevel(percent: number): LoadLevel | undefined {
  if (percent >= CRITICAL_FROM) return "critical";
  return percent >= WARNING_FROM ? "warning" : undefined;
}
