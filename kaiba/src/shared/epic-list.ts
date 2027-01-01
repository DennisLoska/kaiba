import {
  type EpicListItem,
  type EpicNode,
  type EpicState,
  type EpicStatus,
  type Hazard,
  NODE_STATUSES,
  type NodeStatus,
  PR_STATES,
} from "./contracts.ts";
import type { EpicHealth, EpicHealthState } from "./health.ts";
import type { EpicTruth, NodeTruth } from "./truth.ts";
import { NO_WAITS, type WaitCounts } from "./waits.ts";

/** The latest line of each hazard, in the order they were opened. */
export function currentHazards(lines: Iterable<Hazard>): Hazard[] {
  const latest = new Map<string, Hazard>();
  for (const line of lines) latest.set(line.hazard_id, line);
  return [...latest.values()];
}

/** What is not in the event log. The server adds it to each row. */
export interface LiveParts {
  waits?: WaitCounts;
  health?: EpicHealth;
  /** Without it, the row says what the event log says. */
  truth?: EpicTruth;
  icon_url?: string | null;
}

/** The stored state with what was observed in the place of what its events say. The log itself never changes. */
export function observedState(state: EpicState, truth: EpicTruth): EpicState {
  const { status, closed_at } = truth.epic;
  const epic =
    status === state.epic.status ? state.epic : { ...state.epic, status, ...(closed_at !== null && { closed_at }) };
  const nodes = Object.entries(state.nodes).map(([id, node]) => [id, observedNode(node, truth.nodes[id])] as const);
  return { ...state, epic, nodes: Object.fromEntries(nodes) };
}

function observedNode(node: EpicNode, truth: NodeTruth | undefined): EpicNode {
  if (!truth) return node;
  const { status, thread, pr } = truth;
  const next = { ...node, status };
  // The word of the events about the thread is often old, and it would count as an agent at work.
  if (thread && node.thread) next.thread = { ...node.thread, status: thread.state };
  // The same one can have been read before the event that ended it.
  const isOlder = pr?.number === node.pr?.number && node.pr?.state !== "open" && pr?.state === "open";
  if (pr && node.pr && !isOlder) next.pr = { ...node.pr, number: pr.number, url: pr.url, state: pr.state };
  return next;
}

/** The link of the agent that runs the epic. */
export function orchestratorUrl({ epic }: Pick<EpicState, "epic">, truth: EpicTruth | undefined): string | null {
  const { orchestrator_url: recorded } = epic;
  return recorded?.startsWith("t3-thread://") ? recorded : (truth?.coordinator?.url ?? null);
}

/**
 * The row that `/api/epics` returns for one epic. `hazards` are the current ones. With `truth`, its numbers are
 * those of the page of the epic.
 */
export function toListItem(
  stored: EpicState,
  hazards: readonly Hazard[],
  hasSummary: boolean,
  { waits = NO_WAITS, truth, health, icon_url = null }: LiveParts = {},
): EpicListItem {
  const { epic_id, seq, updated_at, epic, nodes } = truth ? observedState(stored, truth) : stored;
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
    health: health ?? eventHealth({ epic, nodes }),
    orchestrator_url: orchestratorUrl(stored, truth),
    icon_url,
  };
}

const HEALTH_OF_STATUS: Record<EpicStatus, EpicHealthState> = {
  planned: "planned",
  active: "running",
  blocked: "blocked",
  closed: "done",
  failed: "failed",
};

/** What the event log alone says about the health of an epic. It names no blocker. */
export function eventHealth({ epic, nodes }: Pick<EpicState, "epic" | "nodes">): EpicHealth {
  const counted = Object.values(nodes).filter(({ type, status }) => type !== "phase" && status !== "skipped");
  const count = (...statuses: readonly NodeStatus[]) =>
    counted.filter(({ status }) => statuses.includes(status)).length;
  return {
    state: HEALTH_OF_STATUS[epic.status],
    done: count("passed", "merged"),
    total: counted.length,
    running: count("running"),
    blockers: [],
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
