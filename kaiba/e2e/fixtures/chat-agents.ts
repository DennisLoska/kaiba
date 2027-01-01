import type { KaibaAiOptions } from "../../server/ai/index.ts";
import { roleOf } from "../../src/shared/role.ts";
import type { AgentSession, SessionDelivery, SessionEntry } from "../../src/shared/sessions.ts";

type Nodes = Readonly<
  Record<string, readonly { session: Omit<AgentSession, "held" | "role">; held: boolean | null; entries: SessionEntry[] }[]>
>;

/**
 * The sessions of the fixture for the tools of the chat. Nothing gets a message: one is delivered after a
 * moment, and a text with "cannot arrive" fails.
 */
export function fixtureAgents(nodes: Nodes): KaibaAiOptions["sessions"] {
  const list = async (_epicId: string, nodeId: string) =>
    (nodes[nodeId] ?? []).map(({ session, held }): AgentSession => ({ ...session, role: roleOf(session.title), held }));
  return {
    list,
    async strongMatches(epicId, nodeId) {
      const sessions = await list(epicId, nodeId);
      return { sessions: sessions.filter(({ matchType }) => matchType !== "mention"), isComplete: true };
    },
    async tail(id) {
      const found = Object.values(nodes).flat().find(({ session }) => session.id === id);
      return found ? { entries: found.entries, reset: true, cursor: null } : null;
    },
    send(_id, text, watch) {
      const delivery: SessionDelivery = {
        id: crypto.randomUUID(),
        status: "queued",
        createdAt: new Date().toISOString(),
        error: null,
      };
      const hasFailed = text.includes("cannot arrive");
      setTimeout(
        () =>
          watch?.onChange?.({
            ...delivery,
            status: hasFailed ? "failed" : "delivered",
            error: hasFailed ? "The agent did not answer" : null,
          }),
        500,
      );
      return delivery;
    },
  };
}
