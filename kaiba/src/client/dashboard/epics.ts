import { type EpicListItem, NODE_STATUSES, type NodeStatus } from "../../shared/contracts.ts";
import { formatElapsed } from "./time.ts";

export const EPIC_FILTERS = ["all", "active", "closed", "imported"] as const;
export type EpicFilter = (typeof EPIC_FILTERS)[number];

const isOver = ({ status }: EpicListItem) => status === "closed" || status === "failed";

/** An imported epic is also active or closed, so it can match two filters. */
export function matchesFilter(epic: EpicListItem, filter: EpicFilter): boolean {
  const over = isOver(epic);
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

export const ATTENTION_LEVELS = ["error", "warning", "none"] as const;
export type AttentionLevel = (typeof ATTENTION_LEVELS)[number];

export interface Attention {
  level: AttentionLevel;
  /** In words and with their number, errors before warnings. */
  reasons: string[];
}

const counted = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

/**
 * Why somebody should look at an epic. `now` is the time of this browser. Only the words depend on it,
 * as the server decides when a wait is too long.
 */
export function epicAttention(epic: EpicListItem, now: number): Attention {
  if (isOver(epic)) return { level: "none", reasons: [] };
  const { failed, blocked } = epic.nodes;
  const { warning: long, stuck, quiet_since: since } = epic.waits;
  // The longest time of all of them, so it comes once.
  const quiet =
    since === null
      ? ""
      : `, quiet for ${long + stuck > 1 ? "up to " : ""}${formatElapsed(now - Date.parse(since))}`;
  const errors: string[] = [];
  if (failed > 0) errors.push(`${counted(failed, "node")} failed`);
  if (blocked > 0) errors.push(`${counted(blocked, "node")} blocked`);
  if (epic.status === "blocked") errors.push("Epic blocked");
  if (stuck > 0) errors.push(`${counted(stuck, "node")} stuck${long > 0 ? "" : quiet}`);

  const warnings: string[] = [];
  if (epic.open_hazards > 0) warnings.push(counted(epic.open_hazards, "open hazard"));
  if (long > 0) warnings.push(`${counted(long, "long wait")}${quiet}`);
  const level = errors.length > 0 ? "error" : warnings.length > 0 ? "warning" : "none";
  return { level, reasons: [...errors, ...warnings] };
}

/** Errors first, then warnings. Within a level the order stays, which is the latest update first. */
export function byAttention(epics: readonly EpicListItem[]): EpicListItem[] {
  const ranks = new Map(
    epics.map((epic) => [epic, ATTENTION_LEVELS.indexOf(epicAttention(epic, 0).level)]),
  );
  return [...epics].sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0));
}

/** The epic that the switcher shows and that the tabs of the epic views lead to. */
export function selectedEpic({
  inAddress,
  last,
  epics,
}: {
  /** The list may not know it yet, or not any more. */
  inAddress: string | undefined;
  /** The one that was chosen or visited last. */
  last: string | undefined;
  /** In the order of the page. */
  epics: readonly EpicListItem[];
}): string | undefined {
  if (inAddress !== undefined) return inAddress;
  return epics.find(({ epic_id }) => epic_id === last)?.epic_id ?? epics[0]?.epic_id;
}
