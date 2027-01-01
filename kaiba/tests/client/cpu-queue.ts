import type { WorldCpu, WorldCpuJob } from "../../src/shared/contracts.ts";
import { minutesAgo } from "./gate.ts";

const job = (id: string, change: Partial<WorldCpuJob>): WorldCpuJob => ({
  ...{ id: id.repeat(12), state: "running", class: "unit", name: "bun test", folder: "example-app" },
  ...{ owner: null, epic_id: null, device: null, threads: 4, want: 4, least: 2, ceiling: "cgroup" },
  ...{ since: minutesAgo(9), started_at: minutesAgo(8) },
  ...change,
});
const inLine = { state: "waiting", threads: null, ceiling: null, started_at: null } as const;
const ours = { owner: "child:43", epic_id: "example-app-42" };

/** Three jobs run, one of them without a hard ceiling, one emulator is outside, and two jobs wait. */
export const BUSY: WorldCpu = {
  threads: 32,
  capacity: 24,
  used: 16,
  outside: 4,
  jobs: [
    job("a", { class: "emulator", name: "emulator", device: "emulator-5554", owner: "example-mobile" }),
    job("b", { class: "e2e", name: "bunx playwright", threads: 8, want: 8, least: 4, ...ours }),
    job("c", { started_at: minutesAgo(1), ceiling: "affinity" }),
    job("d", { ...inLine, class: "e2e", name: "bunx playwright", want: 8, least: 6, since: minutesAgo(4), ...ours }),
    job("e", { ...inLine, class: "build", name: "a-build-script-with-a-long-name", want: 2, least: 2, since: minutesAgo(2) }),
  ],
};
