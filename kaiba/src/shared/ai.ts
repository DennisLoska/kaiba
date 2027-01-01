/**
 * The chat of Kaiba. The page and the server both import this file, so it holds only types and limits.
 * The routes of the chat and the settings are those of `@pelen/kit`. Kaiba adds:
 *
 * - `GET /api/ai/actions/:id` answers with an `ActionView`.
 * - `POST /api/ai/actions/:id/confirm` and `/dismiss` take `{}` and answer with an `ActionView`. An
 *   unknown action gets 404, one that no longer waits 409, and too many active runs 429, which leaves
 *   the action as it is. A start that fails is a 200 with the state `failed`.
 *
 * All of them are for the operator: 401 without a login, and 403 for a login that is not listed.
 */

/** The kind of a custom part with an `OpenPart`. */
export const OPEN_PART = "kaiba.open";
/** The kind of a custom part with the `ActionView` of a proposed run. */
export const ACTION_PART = "kaiba.action";
/** The page sends its address here with every message: a path with its query. */
export const PAGE_HEADER = "x-kaiba-page";

/** The skills that a run can start with. */
export type RunKind = "kaiba" | "oneshot";

export const ACTION_ID_PATTERN = /^[0-9a-f]{32}$/;
export const MAX_GOAL_CHARS = 8_000;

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
