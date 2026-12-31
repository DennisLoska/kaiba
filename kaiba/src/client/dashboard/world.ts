import {
  LEASE_CLASSES,
  type LeaseClass,
  SCOPED_LEASE_CLASSES,
  type WorldLease,
  type WorldObserved,
  type WorldQuota,
  type WorldSnapshot,
} from "../../shared/contracts.ts";
import type { ReceivedWorld } from "../lib/live.tsx";

export const CLASS_LABELS: Record<LeaseClass, string> = {
  emulators: "Android emulators",
  "heavy-tmp-db": "Heavy temp databases",
  "gpu-lmstudio": "AMD GPU",
  "gpu-nvidia": "NVIDIA GPU",
  "repo-release": "Release lock",
  "repo-migration": "Migration lock",
};

/** Display label for a lease class, preferring the observed hardware device name when known. */
export function classLabel(
  leaseClass: LeaseClass,
  observed?: readonly WorldObserved[],
): string {
  const device = observed?.find((entry) => entry.class === leaseClass)?.device?.trim();
  return device || CLASS_LABELS[leaseClass];
}

/** One lease for as long as it is held. Renewing it changes only its times. */
export const leaseKey = (lease: WorldLease) =>
  [lease.source, lease.class, lease.scope ?? "", lease.slot, lease.owner, lease.epic_id ?? ""].join(
    "|",
  );

export interface LeaseClock {
  /** A lease is stale from `expires_at` on, so this is also true before the server says so. */
  stale: boolean;
  remainingMs: number;
  /** What is left of its whole time, from 0 to 1. */
  share: number;
}

/** `now` is the time of the server, see `serverTime`. */
export function leaseClock(lease: WorldLease, now: number): LeaseClock {
  const end = Date.parse(lease.expires_at);
  const remainingMs = Math.max(0, end - now);
  const whole = end - Date.parse(lease.acquired_at);
  return {
    stale: lease.stale || remainingMs === 0,
    remainingMs,
    share: whole > 0 ? Math.min(1, remainingMs / whole) : 0,
  };
}

export type Gauge = { key: string; label: string; scope: string | null } & (
  | { state: "known"; used: number; total: number; free: number }
  /** A class with a scope that no repo holds. */
  | { state: "idle" }
  /** The server did not report a class that it always reports. */
  | { state: "unknown" }
);

/** One gauge per lease class, and one for every repo that holds a lease of a class with a scope. */
export function capacityGauges(
  capacity: WorldSnapshot["capacity"],
  observed?: readonly WorldObserved[],
): Gauge[] {
  return LEASE_CLASSES.flatMap((leaseClass): Gauge[] => {
    const label = classLabel(leaseClass, observed);
    const rows = capacity.filter(
      ({ class: key }) => key === leaseClass || key.startsWith(`${leaseClass}:`),
    );
    if (rows.length === 0) {
      const state = (SCOPED_LEASE_CLASSES as readonly LeaseClass[]).includes(leaseClass)
        ? "idle"
        : "unknown";
      return [{ key: leaseClass, label, scope: null, state }];
    }
    return rows.map(({ class: key, used, total }) => ({
      key,
      label,
      scope: key.length > leaseClass.length ? key.slice(leaseClass.length + 1) : null,
      state: "known",
      used,
      total,
      // Leases of emu-pool count too, so more can be used than this host allows.
      free: Math.max(0, total - used),
    }));
  });
}

export interface ObservedLine {
  text: string;
  unleased: boolean;
}

export function formatObserved(entry: WorldObserved, leasedCount: number | null): ObservedLine {
  if (entry.names === null) return { text: "Use unknown", unleased: false };
  if (entry.names.length === 0) return { text: "Nothing running", unleased: false };
  const list = entry.names.join(", ");
  if (leasedCount === 0) return { text: `Running without a lease: ${list}`, unleased: true };
  return { text: `Running: ${list}`, unleased: false };
}

/** An exhausted pool is back from `retry_after` on, before the server says so. */
export const hasRecovered = (pool: WorldQuota, now: number) =>
  pool.state === "recovered" || Date.parse(pool.retry_after) <= now;

/**
 * The newest of the two, as the stream and the REST answer can arrive in any order. The same snapshot
 * counts from the first time it arrived.
 */
export function latestWorld(
  a: ReceivedWorld | undefined,
  b: ReceivedWorld | undefined,
): ReceivedWorld | undefined {
  if (!a || !b) return a ?? b;
  if (a.snapshot.ts === b.snapshot.ts) return a.receivedAt <= b.receivedAt ? a : b;
  return a.snapshot.ts > b.snapshot.ts ? a : b;
}

/** The time of the server, so a browser with a wrong clock still counts a lease down correctly. */
export const serverTime = ({ snapshot, receivedAt }: ReceivedWorld, now: number) =>
  Date.parse(snapshot.ts) + Math.max(0, now - receivedAt);
