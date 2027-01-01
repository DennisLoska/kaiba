/**
 * What is really going on in an epic, beside what its event log says. The page and the server both import
 * this file, so it holds only types and limits. The server works it out, see `server/truth/`. It never
 * changes the log, and a replay never uses it.
 */

import type { CiState, NodeStatus, PrState } from "./contracts.ts";
import type { SessionProvider } from "./sessions.ts";

/** `asking` waits for an answer. `limited` has used up its quota. */
export const THREAD_STATES = ["running", "asking", "idle", "failed", "limited"] as const;
export type ThreadState = (typeof THREAD_STATES)[number];

/** How the thread of a node was found, the surest way first. */
export const THREAD_LINKS = ["event", "handoff", "record", "pr", "branch"] as const;
export type ThreadLink = (typeof THREAD_LINKS)[number];

/** What the status of a node comes from. */
export const TRUTH_REASONS = ["event", "thread", "pr", "issue"] as const;
export type TruthReason = (typeof TRUTH_REASONS)[number];

export interface ThreadQuestion {
  id: string;
  asked_at: string;
  questions: {
    header: string;
    question: string;
    options: { label: string; description: string }[];
    /** Whether more than one option can be chosen. */
    multi: boolean;
  }[];
}

export interface NodeThread {
  /** The program that runs the thread. */
  host: SessionProvider;
  url: string;
  title: string | null;
  state: ThreadState;
  /** When `state` began. */
  since: string;
  updated_at: string;
  /** Only with the state `asking`. */
  question: ThreadQuestion | null;
  /** When the quota is back, if the host says so. Only with the state `limited`. */
  reset_at: string | null;
  linked_by: ThreadLink;
}

export interface NodePr {
  number: number;
  url: string;
  state: PrState;
  checks: CiState;
  /** When Kaiba last read it. */
  synced_at: string;
}

export interface NodeTruth {
  /** The observed status. The one of the event log is in the state of the epic. */
  status: NodeStatus;
  reason: TruthReason;
  thread: NodeThread | null;
  pr: NodePr | null;
}

export interface EpicTruth {
  /** Every node of the epic. */
  nodes: Record<string, NodeTruth>;
  coordinator: NodeThread | null;
  /** When the sources were last read, or null when none is on. */
  read_at: string | null;
  /** The sources that are on but could not be read, in words. */
  unread: string[];
}
