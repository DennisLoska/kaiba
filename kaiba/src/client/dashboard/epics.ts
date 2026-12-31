import { type EpicListItem, NODE_STATUSES, type NodeStatus } from "../../shared/contracts.ts";

export const EPIC_FILTERS = ["all", "active", "closed", "imported"] as const;
export type EpicFilter = (typeof EPIC_FILTERS)[number];

/** An imported epic is also active or closed, so it can match two filters. */
export function matchesFilter(epic: EpicListItem, filter: EpicFilter): boolean {
  const over = epic.status === "closed" || epic.status === "failed";
  switch (filter) {
    case "all":
      return true;
    case "active":
      return !over;
    case "closed":
      return over;
    case "imported":
      return epic.provenance === "imported-github";
  }
}

/** Every word has to be somewhere in the title, the repo or the ID. */
export function matchesSearch(epic: EpicListItem, search: string): boolean {
  const text = `${epic.title} ${epic.repo} ${epic.epic_id}`.toLowerCase();
  return search
    .toLowerCase()
    .split(/\s+/)
    .every((word) => text.includes(word));
}

export function countByFilter(epics: readonly EpicListItem[]): Record<EpicFilter, number> {
  const counts = { all: 0, active: 0, closed: 0, imported: 0 };
  for (const epic of epics) {
    for (const filter of EPIC_FILTERS) if (matchesFilter(epic, filter)) counts[filter] += 1;
  }
  return counts;
}

/** From done to not begun, so the bar grows from the left. */
const BAR_ORDER: readonly NodeStatus[] = [
  "merged",
  "passed",
  "running",
  "waiting",
  "blocked",
  "failed",
  "pending",
];

export interface Progress {
  done: number;
  /** Without the skipped nodes, which nobody will work on. */
  total: number;
  skipped: number;
  /** What the bar shows, without empty parts. */
  parts: { status: NodeStatus; count: number }[];
}

export function epicProgress(nodes: EpicListItem["nodes"]): Progress {
  const all = NODE_STATUSES.reduce((sum, status) => sum + nodes[status], 0);
  return {
    done: nodes.merged + nodes.passed,
    total: all - nodes.skipped,
    skipped: nodes.skipped,
    parts: BAR_ORDER.map((status) => ({ status, count: nodes[status] })).filter(
      ({ count }) => count > 0,
    ),
  };
}
