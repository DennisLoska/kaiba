/**
 * How long the agents of an epic wait, and for what. The page and the server both import this file, so it
 * holds only types and limits. The server derives every wait, see `server/waits/`.
 *
 * `POST /api/epics/:id/nodes/:node/nudge` takes `NudgeRequest` and answers 202 with `NudgeResponse`. It
 * needs a matching `Origin` and `Content-Type: application/json`. 409 says why nothing was sent.
 */

import type { DeliveryStatus, SessionProvider } from "./sessions.ts";

/** `child` is another agent, also a council. `coordinator`: the agent has handed its work back. */
export const WAIT_KINDS = ["child", "ci", "lease", "gpu", "cpu", "user", "coordinator", "unknown"] as const;
export type WaitKind = (typeof WAIT_KINDS)[number];

/** By how long nothing has happened at the thing that it is for, and not by the age of the wait. */
export const WAIT_LEVELS = ["waiting", "warning", "stuck"] as const;
export type WaitLevel = (typeof WAIT_LEVELS)[number];

export interface WaitTarget {
  sessionId: string;
  provider: SessionProvider;
  title: string | null;
}

/** A message that the user can send to a stuck agent. */
export interface WaitOffer {
  /** Exactly what the agent gets. */
  text: string;
  /** The best match first. Empty when no session can take it. */
  targets: WaitTarget[];
}

export interface NodeWait {
  /** The same for as long as the node waits for the same thing. */
  id: string;
  node: string;
  since: string;
  on: WaitKind;
  /** What exactly, such as `Council round 2` or `#554`. */
  detail: string | null;
  /** The node that it waits for, if it is one of this epic. */
  target: string | null;
  /** The last sign of life of the thing that it is for. */
  last_activity_at: string;
  level: WaitLevel;
  /** Sessions of the node that did something in the last few minutes. */
  agents: number;
  /** Null unless it is stuck, a message can help, and none was sent for this wait. */
  offer: WaitOffer | null;
}

export interface WaitMessage {
  wait_id: string;
  node: string;
  session_id: string;
  provider: SessionProvider;
  text: string;
  sent_at: string;
  /** Whether Kaiba sent it by itself. */
  automatic: boolean;
  status: DeliveryStatus;
  error: string | null;
}

/** For the list of epics. */
export interface WaitCounts {
  warning: number;
  stuck: number;
  /** The earliest `last_activity_at` of those, or null without any. */
  quiet_since: string | null;
}

export const NO_WAITS: WaitCounts = { warning: 0, stuck: 0, quiet_since: null };

export interface NudgeRequest {
  waitId: string;
  sessionId: string;
}

export interface NudgeResponse {
  message: WaitMessage;
}
