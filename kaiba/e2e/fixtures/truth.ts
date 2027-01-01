import type { EpicDetail, EpicState } from "../../src/shared/contracts.ts";
import { eventHealth } from "../../src/shared/epic-list.ts";
import type { NodeTruth } from "../../src/shared/truth.ts";

/**
 * What the fixture server observes about the golden epic: the threads and the pull requests of its event
 * log, which all have ended. Every status is that of the log.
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
            state: "idle",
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
  return {
    truth: { nodes: Object.fromEntries(nodes), coordinator: null, read_at: updated_at, unread: [] },
    health: eventHealth(state),
  };
}
