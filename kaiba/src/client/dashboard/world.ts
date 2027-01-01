import {
  type AgentProvider,
  COUNTED_LEASE_CLASSES,
  type LeaseClass,
  SCOPED_LEASE_CLASSES,
  type WorldLease,
  type WorldObservedDevice,
  type WorldQuota,
  type WorldSnapshot,
} from "../../shared/contracts.ts";
import type { ReceivedWorld } from "../lib/live.tsx";
import { memorySize } from "./gpu.ts";
import { formatCountdown } from "./time.ts";

const CLASS_LABELS: Record<LeaseClass, string> = {
  emulators: "Android emulators",
  "heavy-tmp-db": "Heavy temp databases",
  "repo-release": "Release lock",
  "repo-migration": "Migration lock",
};

export const classLabel = (leaseClass: LeaseClass): string => CLASS_LABELS[leaseClass];

export const AGENT_LABELS: Record<AgentProvider, string> = {
  antigravity: "Antigravity",
  claudeAgent: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
};

/** The same words on the World page and in its panel. */
export const POSTGRES_LABELS: Record<WorldSnapshot["postgres"], string> = {
  accepting: "Accepting",
  rejecting: "Rejecting",
  "no-response": "No response",
  unknown: "Unknown",
};

/** One lease for as long as it is held. Renewing it changes only its times. */
export const leaseKey = (lease: WorldLease) =>
  [lease.source, lease.class, lease.scope ?? "", lease.slot, lease.owner, lease.epic_id ?? ""].join(
    "|",
  );

/** The emulator that a lease names, or the size that it declares. */
export const leaseSubject = ({ device, need_bytes: need }: WorldLease): string | null =>
  device ?? (need === null ? null : memorySize(need));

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

/** One gauge per lease class that is counted, and one for every repo that holds a lease of a class with a scope. */
export function capacityGauges(capacity: WorldSnapshot["capacity"]): Gauge[] {
  return COUNTED_LEASE_CLASSES.flatMap((leaseClass): Gauge[] => {
    const label = classLabel(leaseClass);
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

/** Why nobody holds an emulator. Only `unclear` is no warning, as the lease can be the one. */
export const UNHELD_TEXTS: Record<NonNullable<WorldObservedDevice["unheld"]>, string> = {
  "no-lease":
    "No lease names it. It was started outside the gate, or left running after its lease was released or reaped.",
  expired: "Its lease expired while it kept running.",
  "holder-gone": "Left behind: the process that held it is gone.",
  unclear: "Holder unclear. A lease is held that does not say for which device.",
};

/** "up 9d 2h". `now` is the time of the server, see `serverTime`. */
export const deviceAge = (startedAt: string | null, now: number): string =>
  startedAt === null ? "age unknown" : `up ${formatCountdown(now - Date.parse(startedAt))}`;

/** An exhausted pool is back from `retry_after` on, before the server says so. */
export const quotaState = (pool: WorldQuota, now: number): WorldQuota["state"] =>
  pool.state === "exhausted" && pool.retry_after !== null && Date.parse(pool.retry_after) <= now
    ? "recovered"
    : pool.state;

export interface UsageLine {
  window: string;
  usedPercent: number;
  text: string;
}

/** One line per limit. A window that has reset since says nothing about the current one. */
export function usageLines(pool: WorldQuota, now: number): UsageLine[] {
  return (pool.usage ?? []).flatMap(({ used_percent, window_minutes, resets_at }) => {
    const left = Date.parse(resets_at) - now;
    if (left <= 0) return [];
    return {
      window: `${formatWindow(window_minutes)} limit`,
      usedPercent: used_percent,
      text: `${Math.round(used_percent)}% used, resets in ${formatCountdown(left)}`,
    };
  });
}

function formatWindow(minutes: number): string {
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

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
