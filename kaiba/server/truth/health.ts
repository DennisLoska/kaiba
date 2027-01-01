import type { EpicState } from "../../src/shared/contracts.ts";
import { eventHealth } from "../../src/shared/epic-list.ts";
import type { Blocker, BlockerKind, EpicHealth } from "../../src/shared/health.ts";
import type { NodeThread, NodeTruth } from "../../src/shared/truth.ts";
import type { NodeWait } from "../../src/shared/waits.ts";
import { redactSecrets } from "../sessions/redact.ts";
import { isOpenEpic, nodeRef } from "../waits/derive.ts";
import { type EpicLog, endedWait, eventId } from "../waits/log.ts";

/** A blocker with a summary of this length can have lost the rest of it. */
export const MAX_SUMMARY_CHARS = 200;

export interface HealthInput {
  /** With the observed status of each node. */
  readonly state: EpicState;
  readonly nodes: Readonly<Record<string, NodeTruth>>;
  readonly coordinator: NodeThread | null;
  readonly log: EpicLog;
  readonly waits: readonly NodeWait[];
  /** When a node that is done ended. */
  readonly endedAt: (node: string) => string | null;
  /** When the latest run of the agent of a node began. */
  readonly lastRunAt: (node: string) => string | null;
  /** Whether the issue of the epic was closed as completed. */
  readonly isIssueDone: boolean;
  readonly now: number;
  /** From when on a wait without a sign of life stands in the way. */
  readonly stuckMs: number;
}

/** Whether the epic goes on, and what stands in its way. */
export function healthOf(input: HealthInput): EpicHealth {
  const { state, nodes, isIssueDone } = input;
  const ofEvents = eventHealth(state);
  if (!isOpenEpic(state)) return ofEvents;
  if (isIssueDone) return { ...ofEvents, state: "done" };
  const blockers = blockersOf(input);
  // An agent can also work on a node that waits, for example for its checks.
  const isWorking = Object.entries(state.nodes).some(
    ([id, { type, status }]) => type !== "phase" && (status === "running" || nodes[id]?.thread?.state === "running"),
  );
  const isPlanned = state.epic.status === "planned" && !isWorking;
  return {
    ...ofEvents,
    state: blockers.some(({ kind }) => kind === "question")
      ? "needs_you"
      : !isWorking && (blockers.length > 0 || state.epic.status === "blocked")
        ? "blocked"
        : isPlanned
          ? "planned"
          : "running",
    blockers,
  };
}

function blockersOf(input: HealthInput): Blocker[] {
  const { state, coordinator } = input;
  const ofNodes = Object.keys(state.nodes).flatMap((id) => blockerOf(input, id) ?? []);
  const ofCoordinator = coordinator && ofThread(null, coordinator);
  return [...ofNodes, ...(ofCoordinator ? [ofCoordinator] : [])].sort(
    (a, b) => Date.parse(a.since) - Date.parse(b.since) || (a.id < b.id ? -1 : 1),
  );
}

/** The ID holds nothing that changes while the blocker lasts, or with a restart. */
const blocker = (kind: BlockerKind, node: string | null, name: string, since: string, summary: string): Blocker => ({
  id: `${kind}:${node ?? "coordinator"}:${name}`,
  node,
  kind,
  since,
  summary: redactSecrets(summary).slice(0, MAX_SUMMARY_CHARS),
});

function ofThread(node: string | null, { state, since, question, reset_at }: NodeThread): Blocker | null {
  if (state === "asking") {
    return blocker("question", node, since, since, question?.questions[0]?.question || "It asks a question");
  }
  if (state === "limited") {
    const until = reset_at ? ` until ${reset_at.slice(0, 16).replace("T", " ")} UTC` : "";
    return blocker("limit", node, since, since, `Its usage limit is used up${until}`);
  }
  return state === "failed" ? blocker("failed", node, since, since, "Its last run failed") : null;
}

/** The one that says most about why the node stands still. */
function blockerOf({ state, nodes, log, waits, endedAt, lastRunAt, now, stuckMs }: HealthInput, id: string): Blocker | null {
  const node = state.nodes[id];
  const truth = nodes[id];
  const entry = log.nodes.get(id);
  // A phase only stands for its nodes.
  if (!node || !truth || !entry || node.type === "phase") return null;
  const { thread, reason } = truth;
  const wait = waits.find((known) => known.node === id);
  const fromThread = reason === "thread" && thread ? ofThread(id, thread) : null;
  if (fromThread) return fromThread;
  if (wait?.on === "user") return blocker("question", id, wait.id, wait.since, "It waits for an answer of the user");

  const over = endedWait(entry, state);
  const isOpen = node.status === "waiting" || node.status === "blocked" || node.status === "running";
  const isIdle = thread ? thread.state !== "running" : node.status !== "running" && !wait?.agents;
  const since = over && (over.about.flatMap((target) => endedAt(target) ?? []).sort().at(-1) ?? over.first.ts);
  const ranAt = lastRunAt(id);
  // With a run after that, the agent has gone on already, and it stopped for another reason.
  const hasGoneOn = since !== null && ranAt !== null && Date.parse(ranAt) > Date.parse(since);
  if (over && since && isOpen && isIdle && !hasGoneOn) {
    return blocker("released", id, eventId(over.first), since, `All that it waited for has ended: ${over.about.map(nodeRef).join(", ")}`);
  }
  if (node.status === "blocked" || node.status === "failed") {
    const { first, last } = entry.status ?? {};
    const since = first?.ts ?? state.updated_at;
    return blocker(node.status, id, first ? eventId(first) : since, since, last?.summary ?? node.label);
  }
  if (wait && wait.level !== "waiting" && now - Date.parse(wait.last_activity_at) >= stuckMs) {
    const what = wait.detail === null ? "" : ` It waits for ${wait.detail}.`;
    return blocker("quiet", id, wait.id, wait.last_activity_at, `Nothing has happened there for a long time.${what}`);
  }
  return null;
}
