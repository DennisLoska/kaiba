import type { EpicEvent, EpicNode, EpicState, NodeStatus } from "../../shared/contracts.ts";
import { eventHealth } from "../../shared/epic-list.ts";
import type { Blocker, EpicHealth } from "../../shared/health.ts";
import type { EpicTruth, NodeTruth } from "../../shared/truth.ts";
import { isRecord } from "../lib/util.ts";

type Nodes = Readonly<Record<string, EpicNode>>;

/**
 * The node as it is really doing, for everything that a live page shows. It is `node` itself where the log is
 * right. A status that only repeats the log is ignored, as the events can be newer than that answer.
 */
export function observedNode(node: EpicNode, truth: NodeTruth | undefined): EpicNode {
  // What the log has as done stays so. The last reading of its thread and of GitHub can be older than that.
  if (!truth || DONE.includes(node.status)) return node;
  const next = { ...node };
  if (truth.reason !== "event") next.status = truth.status;
  if (truth.thread && node.thread) {
    const isRunning = truth.thread.state === "running";
    if (isRunning !== (node.thread.status === "running")) {
      next.thread = { ...node.thread, status: isRunning ? "running" : truth.thread.state };
    }
  }
  const { pr } = truth;
  if (pr && node.pr?.number === pr.number) {
    // It can have been read before the event that ended it.
    const isOlder = node.pr.state !== "open" && pr.state === "open";
    if (isOlder) return isUnchanged(next, node) ? node : next;
    if (pr.state !== node.pr.state) next.pr = { ...node.pr, state: pr.state };
    if (pr.checks !== "none" && pr.checks !== node.ci?.state) next.ci = { ...node.ci, state: pr.checks };
  }
  return isUnchanged(next, node) ? node : next;
}

const DONE: readonly NodeStatus[] = ["merged", "passed", "skipped"];

const isUnchanged = (next: EpicNode, node: EpicNode) =>
  next.status === node.status && next.thread === node.thread && next.pr === node.pr && next.ci === node.ci;

/** All nodes of a live page. A replay uses the state of its moment as it is. */
export function observedNodes(nodes: Nodes, truth: EpicTruth | undefined): Nodes {
  if (!truth) return nodes;
  const all = Object.entries(nodes).map(([id, node]) => [id, observedNode(node, truth.nodes[id])] as const);
  return all.every(([id, node]) => node === nodes[id]) ? nodes : Object.fromEntries(all);
}

/**
 * How the epic did at a moment of its history, from the events alone: `events` up to that moment, and the state
 * after them. The blocked and failed nodes of that moment stood in its way.
 */
export function healthAt(state: EpicState, events: readonly EpicEvent[]): EpicHealth {
  const health = eventHealth(state);
  if (state.epic.status === "closed" || state.epic.status === "failed") return health;
  const stuck = new Map<string, EpicNode>();
  for (const [id, node] of Object.entries(state.nodes)) {
    if (node.type !== "phase" && (node.status === "blocked" || node.status === "failed")) stuck.set(id, node);
  }
  if (stuck.size === 0) return health;
  const since = statusEvents(events, state.seq);
  const blockers = [...stuck].map(([id, { status, label }]): Blocker => {
    const event = since.get(id);
    return {
      id: `${status}:${id}`,
      node: id,
      kind: status === "failed" ? "failed" : "blocked",
      since: event?.ts ?? state.updated_at,
      summary: event?.summary ?? label,
    };
  });
  blockers.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  return { ...health, state: health.running === 0 ? "blocked" : health.state, blockers };
}

/** The event that gave each node the status it has after the event `seq`. */
function statusEvents(events: readonly EpicEvent[], seq: number): ReadonlyMap<string, EpicEvent> {
  const found = new Map<string, { status: unknown; event: EpicEvent }>();
  for (const event of events) {
    if (event.seq > seq) break;
    if (!isRecord(event.patch.nodes)) continue;
    for (const [id, change] of Object.entries(event.patch.nodes)) {
      const status = isRecord(change) ? change.status : undefined;
      if (status !== undefined && found.get(id)?.status !== status) found.set(id, { status, event });
    }
  }
  return new Map([...found].map(([id, { event }]) => [id, event]));
}
