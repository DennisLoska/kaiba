import {
  type EpicNode,
  type Hazard,
  type NodeStatus,
  TERMINAL_NODE_STATUSES,
} from "../../shared/contracts.ts";
import type { SessionEntry } from "../../shared/sessions.ts";
import { edgeEnds } from "../canvas/layout.ts";
import type { Timeline } from "../replay/timeline.ts";

export interface NodeRef {
  id: string;
  label: string;
  status: NodeStatus;
}

export type Wait =
  | { kind: "node"; node: NodeRef }
  | { kind: "hazard"; text: string }
  | { kind: "ci"; url: string | undefined }
  | { kind: "council" }
  | { kind: "pr"; number: number; url: string };

export interface NodeContext {
  status: NodeStatus;
  role: string | undefined;
  model: string | undefined;
  epic: { title: string; url: string };
  wave: number | undefined;
  /** The nodes that feed this one. It does not wait for them. */
  follows: NodeRef[];
  dependsOn: NodeRef[];
  now: { text: string; ts: string | undefined } | undefined;
  why: { text: string; url: string | undefined };
  waitsOn: Wait[];
}

/** Not `TERMINAL_NODE_STATUSES`: a failed dependency still blocks the nodes after it. */
const MET: readonly NodeStatus[] = ["passed", "merged", "skipped"];

/** The facts of a node in the live state, whatever moment the canvas shows. */
export function nodeContext(
  timeline: Timeline,
  nodeId: string,
  hazards: readonly Hazard[],
): NodeContext | undefined {
  const state = timeline.latest;
  const node = state?.nodes[nodeId];
  if (!state || !node) return undefined;

  const follows: NodeRef[] = [];
  const dependsOn: NodeRef[] = [];
  for (const [edgeId, { kind }] of Object.entries(state.edges)) {
    const [from, to] = edgeEnds(edgeId) ?? [];
    const source = from === undefined ? undefined : state.nodes[from];
    if (to !== nodeId || from === undefined || !source) continue;
    const ref = { id: from, label: source.label, status: source.status };
    (kind === "feeds" ? follows : dependsOn).push(ref);
  }

  const { title, url, charter } = state.epic;
  const goal = typeof charter?.goal === "string" ? charter.goal : title;
  const last = timeline.events.findLast((event) => event.node === nodeId);
  return {
    status: node.status,
    role: node.role,
    model: node.model,
    epic: { title, url },
    wave: node.wave,
    follows,
    dependsOn,
    now: node.activity
      ? { text: node.activity, ts: undefined }
      : last && { text: last.summary, ts: last.ts },
    why: node.url ? { text: node.label, url: node.url } : { text: goal, url: undefined },
    waitsOn: waitsOf(
      node,
      dependsOn,
      hazards.filter((hazard) => hazard.node === nodeId),
    ),
  };
}

/** The latest tool line if the agent works on this node, else what the epic says. */
export function nowOf(
  context: NodeContext,
  entries: readonly SessionEntry[],
  isWorking: boolean,
): NodeContext["now"] {
  const tool = isWorking ? entries.findLast(({ role }) => role === "tool") : undefined;
  return tool ? { text: tool.text, ts: tool.ts ?? undefined } : context.now;
}

function waitsOf(
  { status, ci, council, pr }: EpicNode,
  dependsOn: readonly NodeRef[],
  hazards: readonly Hazard[],
): Wait[] {
  if (TERMINAL_NODE_STATUSES.includes(status)) return [];
  const waits: Wait[] = [];
  for (const node of dependsOn) if (!MET.includes(node.status)) waits.push({ kind: "node", node });
  for (const { status, summary } of hazards) {
    if (status === "open") waits.push({ kind: "hazard", text: summary });
  }
  if (ci?.state === "pending") waits.push({ kind: "ci", url: ci.url });
  if (council && !council.verdict) waits.push({ kind: "council" });
  if (pr?.state === "open") waits.push({ kind: "pr", number: pr.number, url: pr.url });
  return waits;
}
