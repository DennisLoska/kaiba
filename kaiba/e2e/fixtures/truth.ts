import { type EpicDetail, type EpicState, TERMINAL_NODE_STATUSES } from "../../src/shared/contracts.ts";
import { eventHealth } from "../../src/shared/epic-list.ts";
import type { NodeThread, NodeTruth } from "../../src/shared/truth.ts";

/**
 * What the fixture server observes about the golden epic: the threads and the pull requests of its event
 * log. Everything is as the log says it. At its end, all of them have ended.
 */
export function fixtureTruth(state: EpicState): Pick<EpicDetail, "truth" | "health"> {
  const { updated_at } = state;
  const nodes = Object.entries(state.nodes).map(([id, { status, label, thread, pr, ci }]): [string, NodeTruth] => [
    id,
    {
      status,
      reason: "event",
      thread: thread
        ? {
            host: "t3code",
            url: thread.url,
            title: label,
            role: null,
            state: thread.status === "running" && !TERMINAL_NODE_STATUSES.includes(status) ? "running" : "idle",
            since: updated_at,
            updated_at,
            question: null,
            reset_at: null,
            linked_by: "event",
          }
        : null,
      pr: pr
        ? { number: pr.number, url: pr.url, state: pr.state, checks: ci?.state ?? "none", synced_at: updated_at }
        : null,
    },
  ]);
  // The one whose session is in sessions.json.
  const coordinator: NodeThread = {
    host: "t3code",
    url: "t3-thread://v2/example/42",
    title: `orchestrator: ${state.epic.title}`,
    role: "orchestrator",
    state: "idle",
    since: updated_at,
    updated_at,
    question: null,
    reset_at: null,
    linked_by: "event",
  };
  return {
    truth: {
      epic: { status: state.epic.status, closed_at: state.epic.closed_at ?? null },
      nodes: Object.fromEntries(nodes),
      coordinator,
      read_at: updated_at,
      unread: [],
    },
    health: eventHealth(state),
  };
}
