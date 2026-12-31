const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

const format = (formatter: Intl.DateTimeFormat, ts: string) => {
  const date = new Date(ts);
  return Number.isNaN(date.getTime()) ? ts : formatter.format(date);
};

/** The time of day on the clock of the reader. Show the exact `ts` along with it, as a title. */
export const formatClock = (ts: string) => format(clock, ts);
export const formatDay = (ts: string) => format(day, ts);
export const formatDateTime = (ts: string) => `${formatDay(ts)}, ${formatClock(ts)}`;
export const shortSha = (sha: string) => sha.slice(0, 7);
