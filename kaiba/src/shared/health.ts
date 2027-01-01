/**
 * Whether an epic goes on, and what stands in its way. The page and the server both import this file, so
 * it holds only types and limits.
 */

/** `blocked`: something stands in the way and nothing runs. `needs_you`: only the user can go on. */
export const EPIC_HEALTH_STATES = ["planned", "running", "needs_you", "blocked", "done", "failed"] as const;
export type EpicHealthState = (typeof EPIC_HEALTH_STATES)[number];

/**
 * `question`: an agent waits for an answer. `limit`: its quota is used up. `released`: all that it waited
 * for has ended, and it does not go on. `quiet`: nothing has happened for too long.
 */
export const BLOCKER_KINDS = ["question", "limit", "released", "blocked", "failed", "quiet"] as const;
export type BlockerKind = (typeof BLOCKER_KINDS)[number];

export interface Blocker {
  /** The same for as long as it lasts, also after a restart of Kaiba. */
  id: string;
  /** Null for the coordinator. */
  node: string | null;
  kind: BlockerKind;
  since: string;
  summary: string;
}

export interface EpicHealth {
  state: EpicHealthState;
  /** Passed and merged nodes. Phases and skipped nodes are in none of these numbers. */
  done: number;
  total: number;
  running: number;
  /** The oldest first. */
  blockers: Blocker[];
}
