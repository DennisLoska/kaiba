import type { WorldProcess, WorldProcesses } from "../../src/shared/contracts.ts";
import { minutesAgo } from "./gate.ts";

export const aProcess = (id: string, change: Partial<WorldProcess> = {}): WorldProcess => ({
  ...{ id: id.repeat(12), kind: "proc", name: "bun dev", folder: "example-app", owner: null, epic_id: null },
  ...{ pid: 4711, started_at: minutesAgo(125), ended_at: null, reason: null, processes: [], forced: false, problem: null },
  ...change,
});

/** One process runs, five were ended, and one is only reported. */
export const SWEPT: WorldProcesses = {
  dry_run: false,
  running: [aProcess("a", { owner: "child:43", epic_id: "example-app-42" })],
  orphans: [],
  ended: [
    aProcess("b", { name: "node record.mjs", ended_at: minutesAgo(3), reason: "command", processes: ["chrome", "node"], forced: true }),
    aProcess("c", { kind: "job", name: "bun test", ended_at: minutesAgo(9), reason: "session", processes: ["bun"] }),
    aProcess("d", { ended_at: minutesAgo(61), reason: "cleanup", processes: ["bun"] }),
    aProcess("e", { ended_at: minutesAgo(70), reason: "time", processes: ["bun"] }),
    aProcess("f", { ended_at: minutesAgo(80), reason: "stopped", processes: ["bun"] }),
  ],
  reported: [aProcess("1", { name: "a-server-with-a-long-name", problem: "it was started in another PID namespace" })],
};
