/**
 * The autopilot, which helps agents that stand still to go on. The page and the server both import this
 * file, so it holds only types and limits.
 *
 * - `GET /api/autopilot` answers with an `AutopilotView`. It is for the operator, as the log quotes
 *   messages: 401 without a login, and 403 for a login that is not listed.
 * - `PUT /api/autopilot/settings` takes the settings to change, one or all of `AutopilotSettings`, and
 *   answers with an `AutopilotView`. Settings that are not valid get 400, and then nothing changes.
 * - A `waits.changed` of `/api/stream` also says that there is a new action for that epic, or a new status.
 */

export const MIN_LIMIT_MINUTES = 10;
export const MAX_LIMIT_MINUTES = 1_440;
export const MAX_FALLBACKS = 20;
export const MAX_PAUSED_EPICS = 1_000;

export interface AutopilotFallback {
  provider: string;
  model: string;
}

export interface AutopilotSettings {
  enabled: boolean;
  /** Writes down what it would do, and sends nothing. */
  dry_run: boolean;
  /** How old a blocker has to be. */
  limit_minutes: number;
  /** Whether a model may decide what can be undone. */
  decide: boolean;
  /** What an agent without quota may go on with, the first choice first. Each one once a day in a thread. */
  fallbacks: AutopilotFallback[];
  /** The IDs of the epics that it leaves alone. */
  paused_epics: string[];
}

export const DEFAULT_AUTOPILOT: AutopilotSettings = {
  enabled: false,
  dry_run: false,
  limit_minutes: 60,
  decide: true,
  fallbacks: [],
  paused_epics: [],
};

/** What it did. `alert` only tells the user. */
export const AUTOPILOT_KINDS = ["message", "answer", "resume", "switch_model", "alert"] as const;
export type AutopilotKind = (typeof AUTOPILOT_KINDS)[number];

/** `claimed` is stored before anything is sent. `dry_run` was never sent. */
export const AUTOPILOT_STATUSES = ["claimed", "sent", "failed", "dry_run"] as const;
export type AutopilotStatus = (typeof AUTOPILOT_STATUSES)[number];

export interface AutopilotAction {
  id: string;
  epic_id: string;
  node: string | null;
  blocker_id: string;
  /** From 1, as each blocker has up to three. */
  step: number;
  kind: AutopilotKind;
  /** Who got it: the URL of a thread, `<provider>:<session>` without one, or `user`. */
  target: string;
  /** Exactly what was sent. */
  text: string;
  reason: string;
  status: AutopilotStatus;
  error: string | null;
  created_at: string;
}

export interface AutopilotView {
  settings: AutopilotSettings;
  /** Why it stopped itself, or null. `enabled` is false then, and a user has to turn it on again. */
  paused_reason: string | null;
  /** The latest first. */
  actions: AutopilotAction[];
}
