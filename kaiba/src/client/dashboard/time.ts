const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago `ts` was. A `ts` in the future, from a clock that runs ahead, counts as now. */
export function timeAgo(ts: string, now: number): string {
  const age = now - Date.parse(ts);
  if (Number.isNaN(age)) return ts;
  if (age < MINUTE) return "just now";
  if (age < HOUR) return relative.format(-Math.floor(age / MINUTE), "minute");
  if (age < DAY) return relative.format(-Math.floor(age / HOUR), "hour");
  if (age < 30 * DAY) return relative.format(-Math.floor(age / DAY), "day");
  if (age < 365 * DAY) return relative.format(-Math.floor(age / (30 * DAY)), "month");
  return relative.format(-Math.floor(age / (365 * DAY)), "year");
}

/** In whole minutes: `< 1 min`, `25m`, `1h 05m` or `2d 3h`. */
export function formatElapsed(ms: number): string {
  if (ms < MINUTE) return "< 1 min";
  const whole = ms - (ms % MINUTE);
  return whole < HOUR ? `${whole / MINUTE}m` : formatCountdown(whole);
}

/** The two largest units of `ms`: `2d 3h`, `1h 05m` or `4m 09s`. Never below zero. */
export function formatCountdown(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const two = (value: number) => String(value).padStart(2, "0");
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `${hours}h ${two(minutes % 60)}m`;
  return `${minutes}m ${two(seconds % 60)}s`;
}
