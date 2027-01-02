/**
 * The chat of Kaiba. The page and the server both import this file, so it holds only types and limits.
 * The routes of the chat and the settings are those of `@pelen/kit`. Kaiba adds:
 *
 * - `GET /api/ai/actions/:id` answers with an `ActionView`.
 * - `POST /api/ai/actions/:id/confirm` and `/dismiss` take `{}` and answer with an `ActionView`. An
 *   unknown action gets 404, one that no longer waits 409, and too many active runs 429, which leaves
 *   the action as it is. A start that fails is a 200 with the state `failed`.
 * - `GET /api/ai/messages/:id`, and `POST` to `/confirm` and `/dismiss` below it, do the same for a
 *   prepared message with a `MessageView`. 409 also says why the agent cannot get it now, and 429 that too
 *   many messages already wait for the agent.
 *
 * All of them are for the operator: 401 without a login, and 403 for a login that is not listed.
 */

import type { DeliveryStatus, SessionProvider } from "./sessions.ts";

/** The kind of a custom part with an `OpenPart`. */
export const OPEN_PART = "kaiba.open";
/** The kind of a custom part with the `ActionView` of a proposed run. */
export const ACTION_PART = "kaiba.action";
/** The kind of a custom part with the `MessageView` of a prepared message. */
export const MESSAGE_PART = "kaiba.message";
/** The kind of a custom part with an `EpicProposal`. */
export const EPIC_PART = "kaiba.epic";
/** The page sends its address here with every message: a path with its query. */
export const PAGE_HEADER = "x-kaiba-page";
/** The page sends the ID of the project of a draft epic here with every message of its chat. */
export const PROJECT_HEADER = "x-kaiba-project";

/** The skills that a run can start with. */
export type RunKind = "kaiba" | "oneshot";

export const ACTION_ID_PATTERN = /^[0-9a-f]{32}$/;
export const MAX_GOAL_CHARS = 8_000;

/**
 * An epic that the assistant suggests. Nothing has started: the card shows it, the user can change it, and
 * only their click sends `POST /api/epic-launches`, see `projects.ts`. Never send one without a click.
 */
export interface EpicProposal {
  project_id: string;
  project_title: string;
  name: string;
  instructions: string;
}

/** An address of Kaiba that the model wants to show. */
export interface OpenPart {
  address: string;
  label: string;
}

/**
 * `pending` waits for the click of the user. `ended` finished while Kaiba was not running, so nobody
 * knows how.
 */
export type ActionState =
  | "pending"
  | "starting"
  | "running"
  | "finished"
  | "failed"
  | "ended"
  | "dismissed"
  | "expired";

export interface ActionView {
  /** Only for the page. The model never gets it. */
  id: string;
  kind: RunKind;
  repo: string;
  /** The checkout in which the run starts. */
  folder: string;
  /** Exactly what will run. */
  goal: string;
  state: ActionState;
  /** Until when a pending action can be confirmed. */
  expiresAt: string;
  /** The session of Claude Code, once the user has confirmed the run. */
  sessionId?: string;
  /** Why it failed, without secrets. */
  error?: string;
}

/** `pending` waits for the user. Once they have confirmed it, it has the state of its delivery. */
export type MessageState = "pending" | DeliveryStatus | "dismissed" | "expired";

/** A message to the agent of a node that the model has prepared. */
export interface MessageView {
  /** Only for the page. The model never gets it. */
  id: string;
  epicId: string;
  epicTitle: string;
  nodeId: string;
  nodeLabel: string;
  /** Who gets it. */
  session: { id: string; provider: SessionProvider; title: string | null };
  /** Exactly what the agent gets. */
  text: string;
  state: MessageState;
  /** Until when a pending message can be confirmed. */
  expiresAt: string;
  /** Why it never goes out by itself, also when this browser sends messages without a click. */
  needsClick: string | null;
  /** Why it was not delivered, without secrets. */
  error?: string;
}
