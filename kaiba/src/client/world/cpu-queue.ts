import type { WorldCpu, WorldCpuJob } from "../../shared/contracts.ts";
import { formatCountdown } from "../dashboard/time.ts";

export const CPU_CLASS_LABELS: Record<WorldCpuJob["class"], string> = {
  unit: "Tests",
  e2e: "Browser tests",
  build: "Build",
  emulator: "Emulator",
};

/** What jobs and emulators outside of the queue have together. */
export const threadsInUse = ({ used, outside }: WorldCpu): number => used + outside;

/** For how long a job has been running, or has been waiting. `now` is the time of the server. */
export const jobTime = ({ since, started_at }: WorldCpuJob, now: number): string =>
  formatCountdown(now - Date.parse(started_at ?? since));

export const threadsInWords = (threads: number): string => `${threads} ${threads === 1 ? "thread" : "threads"}`;

/** `6 threads`, or what has to be free for a job that waits. */
export const jobThreads = ({ threads, least, want }: WorldCpuJob): string => {
  if (threads !== null) return threadsInWords(threads);
  return least === want ? `needs ${want}` : `needs ${least} to ${want}`;
};
