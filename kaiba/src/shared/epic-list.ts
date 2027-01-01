import {
  type EpicListItem,
  type EpicState,
  type Hazard,
  NODE_STATUSES,
  PR_STATES,
} from "./contracts.ts";
import { NO_WAITS, type WaitCounts } from "./waits.ts";

/** The latest line of each hazard, in the order they were opened. */
export function currentHazards(lines: Iterable<Hazard>): Hazard[] {
  const latest = new Map<string, Hazard>();
  for (const line of lines) latest.set(line.hazard_id, line);
  return [...latest.values()];
}

/** The row that `/api/epics` returns for one epic. `hazards` are the current ones. */
export function toListItem(
  { epic_id, seq, updated_at, epic, nodes }: EpicState,
  hazards: readonly Hazard[],
  hasSummary: boolean,
  waits: WaitCounts = NO_WAITS,
): EpicListItem {
  const all = Object.values(nodes);
  return {
    epic_id,
    repo: epic.repo,
    title: epic.title,
    status: epic.status,
    phase: epic.phase,
    provenance: epic.provenance,
    started_at: epic.started_at ?? null,
    updated_at,
    closed_at: epic.closed_at ?? null,
    last_seq: seq,
    nodes: countBy(NODE_STATUSES, all, ({ status }) => status),
    prs: countBy(PR_STATES, all, ({ pr }) => pr?.state),
    open_hazards: hazards.filter(({ status }) => status === "open").length,
    has_summary: hasSummary,
    waits,
  };
}

/** How many `items` have each of `keys`. Items without a key are not counted. */
export function countBy<K extends string, T>(
  keys: readonly K[],
  items: readonly T[],
  key: (item: T) => K | undefined,
): Record<K, number> {
  const counts = Object.fromEntries(keys.map((name) => [name, 0])) as Record<K, number>;
  for (const item of items) {
    const name = key(item);
    if (name !== undefined) counts[name] += 1;
  }
  return counts;
}
