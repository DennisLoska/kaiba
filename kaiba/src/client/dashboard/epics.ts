import { type EpicListItem, NODE_STATUSES, type NodeStatus } from "../../shared/contracts.ts";
import type { BlockerKind } from "../../shared/health.ts";
import { formatElapsed } from "./time.ts";

export const EPIC_FILTERS = ["all", "active", "closed", "imported"] as const;
export type EpicFilter = (typeof EPIC_FILTERS)[number];

/** Also when only the server knows it, for example from GitHub. */
const isOver = ({ status, health }: EpicListItem) =>
  status === "closed" || status === "failed" || health.state === "done" || health.state === "failed";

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

/** What a card says about its epic. Done and total are those of its health, as in the list at the side. */
export const cardProgress = ({ nodes, health }: EpicListItem): Progress => ({
  ...epicProgress(nodes),
  done: health.done,
  total: health.total,
});

/** In whole percent. It is 100 only when nothing is left, so 199 of 200 nodes are 99. */
export function epicPercent({ health }: EpicListItem): number {
  // The log of an epic that is done can have nodes that nobody closed.
  if (health.state === "done") return 100;
  const { done, total } = health;
  return total === 0 ? 0 : Math.floor((done * 100) / total);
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

/** How many blockers of a kind there are, and for how long the first of them. */
function blockersOf({ health }: EpicListItem, now: number, kind: BlockerKind) {
  const found = health.blockers.filter((blocker) => blocker.kind === kind);
  const [first] = found;
  return first && { count: found.length, age: ` for ${formatElapsed(now - Date.parse(first.since))}` };
}

/**
 * Why somebody should look at an epic. `now` is the time of this browser. Only the words depend on it,
 * as the server decides when a wait is too long.
 */
export function epicAttention(epic: EpicListItem, now: number): Attention {
  if (isOver(epic)) return { level: "none", reasons: [] };
  const { blockers, state } = epic.health;
  /** A node can be in the log, in what the server sees, or in both. */
  const nodesThat = (kind: "failed" | "blocked") =>
    Math.max(epic.nodes[kind], blockers.filter((blocker) => blocker.kind === kind && blocker.node !== null).length);
  const [failed, blocked] = [nodesThat("failed"), nodesThat("blocked")];
  const { warning: long, stuck, quiet_since: since } = epic.waits;
  // The longest time of all of them, so it comes once.
  const quiet =
    since === null
      ? ""
      : `, quiet for ${long + stuck > 1 ? "up to " : ""}${formatElapsed(now - Date.parse(since))}`;
  const errors: string[] = [];
  const questions = blockersOf(epic, now, "question");
  if (questions) errors.push(`${counted(questions.count, "open question")}${questions.age}`);
  // Something else that only the user can solve.
  else if (state === "needs_you") errors.push(blockers[0]?.summary ?? "Waits for you");
  if (failed > 0) errors.push(`${counted(failed, "node")} failed`);
  if (blocked > 0) errors.push(`${counted(blocked, "node")} blocked`);
  if (blockers.some(({ kind, node }) => kind === "failed" && node === null)) errors.push("The coordinator failed");
  if (epic.status === "blocked" || state === "blocked") errors.push("Epic blocked");
  if (stuck > 0) errors.push(`${counted(stuck, "node")} stuck${long > 0 ? "" : quiet}`);

  const warnings: string[] = [];
  if (epic.open_hazards > 0) warnings.push(counted(epic.open_hazards, "open hazard"));
  if (long > 0) warnings.push(`${counted(long, "long wait")}${quiet}`);
  const limits = blockersOf(epic, now, "limit");
  if (limits) warnings.push(`${counted(limits.count, "usage limit")}${limits.age}`);
  const released = blockersOf(epic, now, "released");
  if (released) warnings.push(`${counted(released.count, "node")} free to go on${released.age}`);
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
