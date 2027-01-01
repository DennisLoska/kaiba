import type { T3Thread } from "../../../server/sessions/t3-reader.ts";
import { iso } from "../waits/helpers.ts";

/** An idle thread without a run. */
export const t3Thread = (extra: Partial<T3Thread> = {}): T3Thread => ({
  id: "thread-43",
  title: "Store",
  isSubagent: false,
  worktree: null,
  branch: null,
  createdAt: iso(0),
  updatedAt: iso(0),
  launchedFrom: null,
  prs: [],
  natives: [],
  run: null,
  runningSince: null,
  subagentSince: null,
  question: null,
  ...extra,
});
