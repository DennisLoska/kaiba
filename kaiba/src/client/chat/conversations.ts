import type { EpicDetail, EpicNode, NodeType } from "../../shared/contracts.ts";
import { orchestratorUrl } from "../../shared/epic-list.ts";
import type { NodeTruth, NodeThread } from "../../shared/truth.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { canHaveAgent } from "../inspector/session-model.ts";
import { issueNumber } from "../lib/nodes.ts";
import { ORCHESTRATOR } from "../lib/route.ts";
import { withoutRole } from "./names.ts";

/** What an agent does, the most urgent first. The list is in this order. */
export const AGENT_PHASES = [
  "asking",
  "failed",
  "limited",
  "blocked",
  "stuck",
  "working",
  "waiting",
  "idle",
  "done",
] as const;
export type AgentPhase = (typeof AGENT_PHASES)[number];

const NEEDS_ATTENTION: readonly AgentPhase[] = ["asking", "failed", "limited", "blocked", "stuck"];
export const needsAttention = (phase: AgentPhase): boolean => NEEDS_ATTENTION.includes(phase);

export interface AgentStatus {
  phase: AgentPhase;
  /** Since when, if that is known. */
  since: string | null;
}

export interface AgentRow extends AgentStatus {
  /** Unique over all epics. */
  key: string;
  epicId: string;
  nodeId: string;
  /** What its session is called, or else its node. */
  name: string;
  /** What its node is called, or the epic of an orchestrator. */
  label: string;
  /** Such as `implementer`, if anything says it. */
  role: string | null;
  /** `#43`, or the ID of a node that is no issue. Empty for an orchestrator. */
  ref: string;
}

export interface OrchestratorRow extends AgentRow {
  /** In the place of the phase, when nobody observes what it does. */
  word: string | null;
}

export function agentStatus({ status, thread }: NodeTruth, wait?: Pick<NodeWait, "since" | "level">): AgentStatus {
  if (status === "merged" || status === "passed" || status === "skipped") {
    return { phase: "done", since: thread?.since ?? null };
  }
  const byThread = thread && THREAD_PHASES[thread.state];
  if (thread && byThread) return { phase: byThread, since: thread.since };
  if (status === "failed" || status === "blocked") return { phase: status, since: thread?.since ?? null };
  if (wait?.level === "stuck") return { phase: "stuck", since: wait.since };
  if (status === "waiting") return { phase: "waiting", since: wait?.since ?? thread?.since ?? null };
  if (status === "running" && !thread) return { phase: "working", since: null };
  return { phase: "idle", since: thread?.since ?? null };
}

/** An idle thread says nothing: its node can wait, or have failed. */
const THREAD_PHASES: Partial<Record<NodeThread["state"], AgentPhase>> = {
  asking: "asking",
  failed: "failed",
  limited: "limited",
  running: "working",
};

const ROLES_BY_TYPE: Partial<Record<NodeType, string>> = { scout: "scout", architect: "architect" };

/** What the agent of a node is for, as far as its epic says so. */
export const roleOfNode = ({ role, type }: Pick<EpicNode, "role" | "type">): string | null =>
  role ?? ROLES_BY_TYPE[type] ?? null;

/** The agent that runs the epic. It is no node, and it has a place also while nobody has found it. */
export function orchestratorRow({ state, truth }: Pick<EpicDetail, "state" | "truth">): OrchestratorRow {
  const { epic_id: epicId, epic } = state;
  const { coordinator, epic: observed } = truth;
  const isOver = observed.status === "closed" || observed.status === "failed";
  // The server observes no thread of an epic that is over, and the epic can still record which one it was.
  const isKnown = orchestratorUrl(state, truth) !== null;
  return {
    phase: isOver ? "done" : ((coordinator && THREAD_PHASES[coordinator.state]) ?? "idle"),
    since: coordinator?.since ?? null,
    key: `${epicId}/${ORCHESTRATOR}`,
    epicId,
    nodeId: ORCHESTRATOR,
    name: withoutRole(coordinator?.title ?? null) ?? epic.title,
    label: epic.title,
    role: ORCHESTRATOR,
    ref: "",
    word: !isKnown ? "Not found" : coordinator || isOver ? null : "State unknown",
  };
}

/** The agents of an epic: who needs the user first, and then who works or waits for the longest time. */
export function agentRows({ state, truth, waits }: Pick<EpicDetail, "state" | "truth" | "waits">): AgentRow[] {
  const rows = Object.entries(state.nodes).flatMap(([nodeId, node]): AgentRow[] => {
    const observed: NodeTruth = truth.nodes[nodeId] ?? { status: node.status, reason: "event", thread: null, pr: null };
    const hasBegun = observed.status !== "pending" || observed.thread !== null || node.thread !== undefined;
    if (!canHaveAgent(node) || !hasBegun) return [];
    const status = agentStatus(observed, waits.find((wait) => wait.node === nodeId));
    return [
      {
        ...status,
        since: status.since ?? (status.phase === "done" ? node.ended_at : node.started_at) ?? null,
        key: `${state.epic_id}/${nodeId}`,
        epicId: state.epic_id,
        nodeId,
        name: withoutRole(observed.thread?.title ?? null) ?? node.label,
        label: node.label,
        role: observed.thread?.role ?? roleOfNode(node),
        ref: issueNumber(nodeId, node) ?? nodeId,
      },
    ];
  });
  return rows.toSorted(byUrgency);
}

function byUrgency(a: AgentRow, b: AgentRow): number {
  const byPhase = AGENT_PHASES.indexOf(a.phase) - AGENT_PHASES.indexOf(b.phase);
  if (byPhase !== 0) return byPhase;
  const [first, second] = [a, b].map(({ since }) => (since === null ? Number.NaN : Date.parse(since)));
  // The latest to finish first. Of all others, the one that is at it for the longest time.
  const byTime = a.phase === "done" ? (second ?? 0) - (first ?? 0) : (first ?? 0) - (second ?? 0);
  return Number.isNaN(byTime) ? a.key.localeCompare(b.key, "en", { numeric: true }) : byTime;
}

/** Every word has to be in the name, the role, the number or the epic. */
export function matchesSearch(
  row: Pick<AgentRow, "name" | "label" | "role" | "ref" | "nodeId">,
  epicTitle: string,
  search: string,
): boolean {
  const text = [row.name, row.label, row.role, row.ref, row.nodeId, epicTitle].join(" ").toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}
