import type { Config } from "../config.ts";
import { readCpuJobs } from "../cpu-queue.ts";
import type { KaibaDb } from "../db.ts";
import { readGateWaits } from "../gate-waits.ts";
import { readGpuClaims } from "../gpu.ts";
import type { SessionService } from "../sessions/service.ts";
import type { StreamHub } from "../stream.ts";
import type { Truth } from "../truth/index.ts";
import { readLeases } from "../world.ts";
import { createWaitTracker, type WaitTracker, type WaitTrackerOptions } from "./tracker.ts";

/** The waits of this host. Nothing runs before `start`. */
export function trackWaits(
  config: Config,
  db: KaibaDb,
  sessions: SessionService,
  streamHub: StreamHub,
  truth: Pick<Truth, "apply" | "threads">,
  autopilot: Required<Pick<WaitTrackerOptions, "hasAutopilot" | "autopilotSentAt">>,
): WaitTracker {
  return createWaitTracker({
    db,
    sessions,
    observe: (state) => truth.apply(state),
    readThreads: (state) => truth.threads(state),
    readLeases: (nowIso) => readLeases(config, nowIso),
    readClaims: () => readGpuClaims(config.gpuDir),
    readWaits: () => readGateWaits(config.waitsDir),
    readJobs: () => readCpuJobs(config.cpuDir, config.procDir),
    publish: (epicId) => streamHub.publishWaitsChanged(epicId),
    settings: config.waits,
    ...autopilot,
  });
}
