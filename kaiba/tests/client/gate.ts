import type {
  WaitResource,
  WorldGpu,
  WorldGpuWorkload,
  WorldLease,
  WorldSnapshot,
  WorldWait,
} from "../../src/shared/contracts.ts";

export const TS = "2026-01-05T11:15:00.000Z";
export const NOW = Date.parse(TS);
export const CARD = "0000:01:00.0";
export const GIB = 1024 ** 3;
export const minutesAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
/** An agent of no epic. */
export const agent = (owner: string) => ({ owner, epic_id: null });

type LeaseResource = Extract<WaitResource, { kind: "lease" }>;
type GpuResource = Extract<WaitResource, { kind: "gpu" }>;
export const aLease = (change: Partial<LeaseResource> = {}): LeaseResource => ({
  kind: "lease",
  class: "repo-release",
  scope: "example/app",
  device: null,
  need_bytes: null,
  ...change,
});
export const emulator = (device: string | null = null) =>
  aLease({ class: "emulators", scope: null, device });
export const aGpu = (target: string, change: Partial<GpuResource> = {}): GpuResource => ({
  kind: "gpu",
  type: "use",
  pool: CARD,
  target,
  need_bytes: null,
  ...change,
});

/** `owner` waits for `resource`, which the `holders` have. */
export function gateWait(
  owner: string,
  resource: WaitResource,
  holders: readonly string[],
  change: Partial<WorldWait> = {},
): WorldWait {
  return {
    id: owner,
    ...agent(owner),
    resource,
    reason: resource.kind === "gpu" ? "in-use" : "full",
    blocked_by: holders.map(agent),
    deadlock: null,
    since: minutesAgo(5),
    asked_at: minutesAgo(1),
    expires_at: minutesAgo(-9),
    ...change,
  };
}

export function heldLease(owner: string, change: Partial<WorldLease> = {}): WorldLease {
  return {
    class: "repo-release",
    scope: "example/app",
    slot: 0,
    ...agent(owner),
    acquired_at: minutesAgo(10),
    expires_at: minutesAgo(-20),
    stale: false,
    source: "agent-world",
    device: null,
    need_bytes: null,
    ...change,
  };
}

export const workload = (name: string, users: readonly string[] = []): WorldGpuWorkload => ({
  name,
  bytes: GIB,
  reserved_bytes: 0,
  activity: "active",
  uses: users.map((owner) => ({ ...agent(owner), changed: null })),
  change: null,
});

export const graphicsCard = (workloads: WorldGpuWorkload[], change: Partial<WorldGpu> = {}): WorldGpu => ({
  id: CARD,
  name: "Example GPU",
  total_bytes: 32 * GIB,
  used_bytes: 16 * GIB,
  reserved_bytes: 0,
  measured: true,
  workloads,
  ...change,
});

export function hostWorld(change: Partial<WorldSnapshot> = {}): WorldSnapshot {
  return {
    ts: TS,
    leases: [],
    waits: [],
    capacity: [],
    gpus: null,
    tmp: null,
    postgres: "accepting",
    quota: [],
    observed: [],
    agents: [],
    ...change,
  };
}

/** `a` has the workload and wants the release lock. `b` has the lock, and wants to change the workload. */
export function circleWorld({ a = 3, b = 4 } = {}): WorldSnapshot {
  const lock = aLease();
  const model = aGpu("example-chat", { type: "change" });
  const deadlock = {
    cycle: [
      { ...agent("a"), resource: lock },
      { ...agent("b"), resource: model },
    ],
    release: [aGpu("example-chat")],
  };
  return hostWorld({
    leases: [heldLease("b")],
    gpus: [graphicsCard([workload("example-chat", ["a"])])],
    waits: [
      gateWait("b", model, ["a"], { since: minutesAgo(b) }),
      gateWait("a", lock, ["b"], { since: minutesAgo(a), deadlock }),
    ],
  });
}
