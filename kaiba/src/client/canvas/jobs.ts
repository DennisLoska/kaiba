import type { EpicEvent, EpicNode, EventKind } from "../../shared/contracts.ts";
import { isActive } from "../../shared/activity.ts";
import type { NodeWait } from "../../shared/waits.ts";

export { isActive };

export interface Job {
  id: string;
  node: EpicNode;
  /** The last event about the node. */
  event: EpicEvent | undefined;
  /** When the work on it began. */
  since: string | undefined;
  wait: NodeWait | undefined;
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

/** What the coordinator has to go on with is no job of an agent. */
const isJob = (wait: NodeWait | undefined) =>
  wait !== undefined && (wait.on !== "coordinator" || wait.agents > 0);

/**
 * The nodes that an agent works on or waits at after the event `seq`, in the given order. A phase is only the frame
 * around the work, so phases come last.
 */
export function liveJobs(
  nodes: Readonly<Record<string, EpicNode>>,
  order: readonly string[],
  events: readonly EpicEvent[],
  seq: number,
  waits: readonly NodeWait[] = [],
  /** Whether the agent of a node has a question. */
  isAsking: (id: string) => boolean = () => false,
): Job[] {
  const waitOf = new Map(waits.map((wait) => [wait.node, wait]));
  const jobs = new Map<string, Job>();
  for (const id of order) {
    const node = nodes[id];
    const wait = waitOf.get(id);
    if (!node || !(isActive(node) || isJob(wait) || isAsking(id))) continue;
    jobs.set(id, { id, node, event: undefined, since: node.started_at, wait });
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
