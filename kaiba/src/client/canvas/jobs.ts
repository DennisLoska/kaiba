import {
  type EpicEvent,
  type EpicNode,
  type EventKind,
  TERMINAL_NODE_STATUSES,
} from "../../shared/contracts.ts";

/** Whether an agent works on this node. A coordinator marks it as waiting while its PR is open. */
export function isActive(node: EpicNode): boolean {
  // Many merged nodes still say that their thread runs.
  if (TERMINAL_NODE_STATUSES.includes(node.status)) return false;
  if (node.status === "running" || node.thread?.status === "running") return true;
  return node.council !== undefined && node.council.verdict === undefined;
}

export interface Job {
  id: string;
  node: EpicNode;
  /** The last event about the node. */
  event: EpicEvent | undefined;
  /** When the work on it began. */
  since: string | undefined;
}

/** Where the work of a node begins. The council and the checks come later. */
const STARTS: ReadonlySet<EventKind> = new Set<EventKind>([
  "epic.started",
  "epic.phase",
  "child.launched",
  "scout.started",
  "architect.started",
  "release.started",
  "deploy.started",
  "acceptance.started",
]);

/**
 * The nodes that an agent works on after the event `seq`, in the given order. A phase is only the frame
 * around the work, so phases come last.
 */
export function liveJobs(
  nodes: Readonly<Record<string, EpicNode>>,
  order: readonly string[],
  events: readonly EpicEvent[],
  seq: number,
): Job[] {
  const jobs = new Map<string, Job>();
  for (const id of order) {
    const node = nodes[id];
    if (node && isActive(node)) jobs.set(id, { id, node, event: undefined, since: node.started_at });
  }
  if (jobs.size > 0) {
    for (const event of events) {
      if (event.seq > seq) break;
      const job = event.node === undefined ? undefined : jobs.get(event.node);
      if (!job) continue;
      job.event = event;
      if (job.node.started_at === undefined && STARTS.has(event.kind)) job.since = event.ts;
    }
  }
  const all = [...jobs.values()];
  const isPhase = ({ node }: Job) => node.type === "phase";
  return [...all.filter((job) => !isPhase(job)), ...all.filter(isPhase)];
}
