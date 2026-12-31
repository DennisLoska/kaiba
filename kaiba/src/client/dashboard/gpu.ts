import { formatGib } from "@pelen/kit/system";
import type { WorldGpu, WorldGpuWorkload } from "../../shared/contracts.ts";

type Use = WorldGpuWorkload["uses"][number];
type Change = NonNullable<WorldGpuWorkload["change"]>;

/** The smallest size that does not read as 0.0 GiB. */
const SMALLEST_SHOWN = 0.05 * 1024 ** 3;

/** From 0 to 1, or null when one of them is unknown. */
export function usedShare(bytes: number | null, total: number | null): number | null {
  if (bytes === null || total === null || total <= 0) return null;
  return Math.min(1, Math.max(0, bytes / total));
}

export const memorySize = (bytes: number): string =>
  bytes > 0 && bytes < SMALLEST_SHOWN ? "<0.1 GiB" : formatGib(bytes, 1);

/** "22.0 GiB of 32 GiB" */
export function cardSize({
  used_bytes: used,
  total_bytes: total,
}: Pick<WorldGpu, "used_bytes" | "total_bytes">): string {
  const size = used === null ? "Unknown" : memorySize(used);
  if (total !== null) return `${size} of ${formatGib(total, 0)}`;
  return used === null ? size : `${size} used`;
}

/** "16.0 GiB, 50%" */
export function workloadSize({ bytes }: Pick<WorldGpuWorkload, "bytes">, total: number | null) {
  if (bytes === null) return "Unknown";
  if (bytes === 0) return "Not loaded";
  const share = usedShare(bytes, total);
  if (share === null) return memorySize(bytes);
  return `${memorySize(bytes)}, ${share < 0.01 ? "<1" : Math.round(share * 100)}%`;
}

export const reservedLabel = (bytes: number): string => `${memorySize(bytes)} reserved`;

/**
 * What a workload without a claim does. Null when somebody has one. A change that is only requested
 * explains memory that is still there, but not work.
 */
export function unclaimedState({
  activity,
  uses,
  change,
}: Pick<WorldGpuWorkload, "activity" | "uses" | "change">): "active" | "idle" | "unknown" | null {
  if (uses.length > 0 || change?.state === "held") return null;
  if (activity === "active") return "active";
  return change ? null : (activity ?? "unknown");
}

export const holderLabel = ({ owner, epic_id: epicId }: Pick<Use, "owner" | "epic_id">): string =>
  epicId ? `${owner} (${epicId})` : owner;

const REASONS: Record<Change["reason"], string> = {
  "no-room": "not enough room",
  reconfigure: "other settings",
  wedged: "not responding",
};

/** What happens to the workload, by whom and why. The note is not in it. */
export const changeLabel = (change: Change): string =>
  `${change.state === "held" ? "Being changed" : "Change requested"} by ${holderLabel(change)}: ${REASONS[change.reason]}`;
