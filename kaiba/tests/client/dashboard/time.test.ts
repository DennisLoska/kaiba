import { expect, test } from "bun:test";
import { formatCountdown, formatElapsed, timeAgo } from "../../../src/client/dashboard/time.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test("a countdown shows the two largest units and stops at zero", () => {
  expect(formatCountdown(17 * MINUTE)).toBe("17m 00s");
  expect(formatCountdown(4 * MINUTE + 8.2 * SECOND)).toBe("4m 09s");
  expect(formatCountdown(HOUR + 5 * MINUTE + 59 * SECOND)).toBe("1h 05m");
  expect(formatCountdown(2 * DAY + 3 * HOUR)).toBe("2d 3h");
  expect(formatCountdown(0)).toBe("0m 00s");
  expect(formatCountdown(-MINUTE)).toBe("0m 00s");
});

test("an elapsed time shows whole minutes", () => {
  expect(formatElapsed(0)).toBe("< 1 min");
  expect(formatElapsed(59.9 * SECOND)).toBe("< 1 min");
  expect(formatElapsed(-HOUR)).toBe("< 1 min");
  expect(formatElapsed(MINUTE)).toBe("1m");
  expect(formatElapsed(25 * MINUTE + 59.9 * SECOND)).toBe("25m");
  expect(formatElapsed(HOUR + 5 * MINUTE + 59.9 * SECOND)).toBe("1h 05m");
  expect(formatElapsed(2 * DAY + 3 * HOUR)).toBe("2d 3h");
});

test("the age of a time", () => {
  const ts = "2026-01-05T11:15:00.000Z";
  const ago = (age: number) => timeAgo(ts, Date.parse(ts) + age);
  expect(ago(-HOUR)).toBe("just now");
  expect(ago(59 * SECOND)).toBe("just now");
  expect(ago(MINUTE)).toBe("1 minute ago");
  expect(ago(3 * HOUR)).toBe("3 hours ago");
  expect(ago(DAY)).toBe("yesterday");
  expect(ago(12 * DAY)).toBe("12 days ago");
  expect(ago(60 * DAY)).toBe("2 months ago");
  expect(ago(800 * DAY)).toBe("2 years ago");
  expect(timeAgo("no time", 0)).toBe("no time");
});
