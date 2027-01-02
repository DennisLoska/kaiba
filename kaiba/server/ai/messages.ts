import { randomBytes } from "node:crypto";
import type { MessageView } from "../../src/shared/ai.ts";
import { withOrigin } from "../../src/shared/origin.ts";
import { type AgentSession, MAX_MESSAGE_CHARS } from "../../src/shared/sessions.ts";
import type { KaibaDb } from "../db.ts";
import { redactSecrets } from "../sessions/redact.ts";
import type { SessionService } from "../sessions/service.ts";
import { type Checked, checkText } from "./goal.ts";

const PENDING_MS = 10 * 60_000;
const MAX_PENDING = 100;
const MAX_FINISHED = 50;
const MAX_LABEL_CHARS = 200;

const UNKNOWN = "Kaiba does not know this message";
const NO_AGENT = "Kaiba knows no agent of this node";
const CHANGED = "The agent of this node has changed since. Ask for the message again";
const UNREADABLE = "Kaiba cannot read all agents of this node now. Try it again";
const UNSUPPORTED = "The agent of this node takes no messages";

export type MessageAnswer =
  | { readonly status: 200; readonly message: MessageView }
  | { readonly status: 404 | 409 | 429; readonly error: string };

export interface MessageStore {
  /** Keeps a message for the user to confirm. Nothing is sent. The node has to exist. */
  propose(input: {
    readonly epicId: string;
    readonly nodeId: string;
    readonly text: unknown;
    readonly needsClick: string | null;
  }): Promise<Checked<MessageView>>;
  get(id: string): MessageView | null;
  /** Sends what the server has stored under this ID, once, and only to the agent that the card names. */
  confirm(id: string, options?: { readonly automatic?: boolean }): Promise<MessageAnswer>;
  dismiss(id: string): MessageAnswer;
}

export interface MessageStoreOptions {
  readonly db: Pick<KaibaDb, "getEpicDetail">;
  readonly sessions: Pick<SessionService, "strongMatches" | "send">;
  readonly now?: () => number;
}

/**
 * The agent of a node: the strongest match, and the latest one of several. Of those, one that takes
 * messages goes first. A weaker match never stands in for it, as that is another agent.
 */
export function agentOf(sessions: readonly AgentSession[]): AgentSession | null {
  const best = sessions.filter(({ matchType }) => matchType === sessions[0]?.matchType);
  return best.find(({ sendMode }) => sendMode !== "unsupported") ?? best[0] ?? null;
}

/** Messages that the model has prepared. They are in memory, like the queue that delivers them. */
export function createMessageStore({ db, sessions, now = Date.now }: MessageStoreOptions): MessageStore {
  /** In the order of their last change. */
  const messages = new Map<string, MessageView>();

  const settle = (message: MessageView, state: MessageView["state"], error?: string): void => {
    message.state = state;
    if (error === undefined) delete message.error;
    else message.error = error;
    if (!messages.delete(message.id)) return;
    messages.set(message.id, message);
    prune();
  };

  const prune = (): void => {
    const all = [...messages.values()];
    const pending = all.filter(({ state }) => state === "pending");
    const finished = all.filter(({ state }) => !["pending", "queued", "sending"].includes(state));
    for (const { id } of [...pending.slice(0, -MAX_PENDING), ...finished.slice(0, -MAX_FINISHED)]) {
      messages.delete(id);
    }
  };

  const find = (id: string): MessageView | undefined => {
    const message = messages.get(id);
    if (message?.state === "pending" && now() >= Date.parse(message.expiresAt)) settle(message, "expired");
    return message;
  };

  /** The message when it still waits for the user, or the answer that says why it does not. */
  const takePending = (id: string): MessageView | Exclude<MessageAnswer, { status: 200 }> => {
    const message = find(id);
    if (!message) return { status: 404, error: UNKNOWN };
    if (message.state === "pending") return message;
    return { status: 409, error: `This message no longer waits for you: it is ${message.state}` };
  };

  return {
    async propose({ epicId, nodeId, text, needsClick }) {
      const checked = checkText("text", text, MAX_MESSAGE_CHARS);
      if (!checked.ok) return checked;
      const state = db.getEpicDetail(epicId)?.state;
      const found = await sessions.strongMatches(epicId, nodeId);
      const agent = agentOf(found?.sessions ?? []);
      if (!agent) return { ok: false, error: found?.isComplete === false ? UNREADABLE : NO_AGENT };
      if (agent.sendMode === "unsupported") return { ok: false, error: reasonOf(agent) };
      const equals = (found?.sessions ?? []).filter(({ matchType }) => matchType === agent.matchType);
      // Only its thread is surely the agent of the node. For any other, the user has to read the name on the card
      // when there are several, and when the thread can be among what could not be read.
      const doubt =
        agent.matchType === "thread"
          ? null
          : found?.isComplete === false
            ? "Kaiba could not read all agents of this node, so this can be the wrong one."
            : equals.length > 1
              ? "Several agents have worked on this node."
              : null;
      const message: MessageView = {
        id: randomBytes(16).toString("hex"),
        epicId,
        epicTitle: toLabel(state?.epic.title ?? epicId),
        nodeId,
        nodeLabel: toLabel(state?.nodes[nodeId]?.label ?? nodeId),
        session: { id: agent.id, provider: agent.provider, title: agent.title },
        text: checked.value,
        state: "pending",
        expiresAt: new Date(now() + PENDING_MS).toISOString(),
        needsClick: needsClick ?? doubt,
      };
      messages.set(message.id, message);
      prune();
      return { ok: true, value: { ...message } };
    },

    get(id) {
      const message = find(id);
      return message ? { ...message } : null;
    },

    async confirm(id, { automatic = false } = {}) {
      const message = takePending(id);
      if ("status" in message) return message;
      // Nothing waits between the check and this line, so a second click finds the message used.
      message.state = "queued";
      const putBack = (status: 409 | 429, error: string): MessageAnswer => {
        message.state = "pending";
        return { status, error };
      };
      let found: Awaited<ReturnType<SessionService["strongMatches"]>>;
      try {
        found = await sessions.strongMatches(message.epicId, message.nodeId);
      } catch (cause) {
        console.error("kaiba: the agents of a node could not be read:", cause);
        return putBack(409, UNREADABLE);
      }
      const agent = agentOf(found?.sessions ?? []);
      if (agent?.id !== message.session.id) {
        if (found?.isComplete === false) return putBack(409, UNREADABLE);
        settle(message, "failed", CHANGED);
        return { status: 409, error: CHANGED };
      }
      if (agent.sendMode === "unsupported") return putBack(409, reasonOf(agent));
      const delivery = sessions.send(agent.id, withOrigin(automatic ? "automatic" : "assistant", message.text), {
        onChange: ({ status, error }) => settle(message, status, error ?? undefined),
      });
      if (!delivery) return putBack(429, "Too many messages already wait for this agent");
      return { status: 200, message: { ...message } };
    },

    dismiss(id) {
      const message = takePending(id);
      if ("status" in message) return message;
      settle(message, "dismissed");
      return { status: 200, message: { ...message } };
    },
  };
}

const reasonOf = ({ sendReason }: AgentSession): string => (sendReason ? `${UNSUPPORTED}: ${sendReason}` : UNSUPPORTED);

const toLabel = (text: string): string => redactSecrets(text).slice(0, MAX_LABEL_CHARS);
