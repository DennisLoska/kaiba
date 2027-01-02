/**
 * The agent sessions of an epic node. The page and the server both import this file, so it holds only
 * types and limits.
 *
 * - `GET /api/epics/:id/nodes/:node/sessions` answers with `NodeSessionsResponse`. The node `orchestrator`
 *   has the session of the agent that runs the epic.
 * - `GET /api/sessions/:id/stream` sends `SessionStreamEvents`. It has no event IDs: a new connection
 *   starts with the latest entries again.
 * - `POST /api/sessions/:id/messages` takes `SendMessageRequest` and answers 202 with
 *   `SendMessageResponse`. It needs a matching `Origin` and `Content-Type: application/json`. Files are
 *   attached as `uploads.ts` says.
 * - `POST /api/sessions/:id/interrupt` takes `InterruptRequest` and answers 202 with
 *   `InterruptResponse`, under the same rules. It withdraws a waiting message, or stops the turn of the
 *   one that is being sent. 409 says why neither is possible.
 *
 * The server only knows the ID of a session after it listed the node, so a 404 for a known ID means
 * that Kaiba has restarted: list the node again.
 */

import { AGENT_PROVIDERS } from "./contracts.ts";

/** `t3code` is a fallback that only exists when `KAIBA_T3_SESSIONS` turns it on. */
export const SESSION_PROVIDERS = [...AGENT_PROVIDERS, "t3code"] as const;
export type SessionProvider = (typeof SESSION_PROVIDERS)[number];

/** From the strongest to the weakest reason to show a session at a node. */
export const MATCH_TYPES = ["thread", "worktree", "branch", "mention"] as const;
export type MatchType = (typeof MATCH_TYPES)[number];

/**
 * - `live`: the agent gets the message at once, also while it works.
 * - `when-idle`: Kaiba keeps the message until no process holds the session, and then resumes it.
 * - `unsupported`: sending is not possible. `sendReason` says why.
 */
export const SEND_MODES = ["live", "when-idle", "unsupported"] as const;
export type SendMode = (typeof SEND_MODES)[number];

export const SESSION_ID_PATTERN = /^[0-9a-f]{32}$/;
export const MAX_MESSAGE_CHARS = 8_000;
/** Entries that a new stream starts with, at most. */
export const MAX_TAIL_ENTRIES = 200;

export interface SendSupport {
  sendMode: SendMode;
  sendReason: string | null;
}

export interface AgentSession extends SendSupport {
  /** Opaque. It is neither the ID of the provider nor a path. */
  id: string;
  provider: SessionProvider;
  title: string | null;
  /** From a title such as `scout: the login page`. */
  role: string | null;
  matchType: MatchType;
  branch: string | null;
  updatedAt: string;
  /** Whether a process holds the session. Null when Kaiba cannot tell. */
  held: boolean | null;
  /**
   * The model that it runs with, such as `claude-opus-5-6`, or null when that is unknown. The server
   * always sends it.
   */
  model?: string | null;
}

export interface NodeSessionsResponse {
  /** The strongest match first, then the latest. */
  sessions: AgentSession[];
}

export interface SessionEntry {
  /** An entry with a known ID replaces the earlier one, as an agent can still be writing it. */
  id: string;
  /** A `tool` entry only names the tool and what it works on. Kaiba never sends tool output. */
  role: "user" | "assistant" | "tool";
  text: string;
  truncated: boolean;
  ts: string | null;
}

/**
 * `queued` waits until no process holds the session. `sending` lasts until the resumed turn ends, which
 * can take long. `stopped` was withdrawn or stopped by a user. Kaiba keeps deliveries in memory, so a
 * restart drops the queued ones.
 */
export type DeliveryStatus = "queued" | "sending" | "delivered" | "failed" | "stopped";

export interface SessionDelivery {
  id: string;
  status: DeliveryStatus;
  createdAt: string;
  error: string | null;
}

export interface SessionState extends SendSupport {
  /** Whether a process holds the session. Null when Kaiba cannot tell. */
  held: boolean | null;
  /** As in `AgentSession`. It follows when the agent switches. */
  model?: string | null;
  /** The latest deliveries of Kaiba to this session, oldest first. */
  deliveries: SessionDelivery[];
  /** The delivery whose turn can be stopped, or the reason why there is none. One of them is null. */
  interrupt: { deliveryId: string | null; reason: string | null };
}

/** The `event:` names of `/api/sessions/:id/stream` and their data. */
export interface SessionStreamEvents {
  /** With `reset`, the entries replace all earlier ones. The first event always has it. */
  "session.entries": { reset: boolean; entries: SessionEntry[] };
  "session.state": SessionState;
}

export interface SendMessageRequest {
  /** 1 to `MAX_MESSAGE_CHARS` characters. It can be empty with `attachments`. */
  text: string;
  /** IDs of files that were uploaded to this session, see `uploads.ts`. */
  attachments?: string[];
}

export interface SendMessageResponse {
  delivery: SessionDelivery;
}

export interface InterruptRequest {
  deliveryId: string;
}

export interface InterruptResponse {
  /** `stopped` if the message was still waiting. Else it stays `sending` until its turn has ended. */
  delivery: SessionDelivery;
}
