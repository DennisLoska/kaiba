import { withoutOrigin } from "../../src/shared/origin.ts";
import type {
  MatchType,
  SendSupport,
  SessionEntry,
  SessionProvider,
} from "../../src/shared/sessions.ts";
import type { OnUnreadable } from "./database.ts";
import { redactSecrets } from "./redact.ts";

/** What Kaiba knows of a node to find its sessions. */
export interface NodeQuery {
  readonly nodeId: string;
  /** The issue key of an `issue:` node, otherwise null. */
  readonly issue: string | null;
  /** The keys of all issues of the epic. */
  readonly issues: readonly string[];
  readonly epicId: string;
  readonly epicIssue: number;
  readonly epicRepo: string;
  readonly threadIds: ReadonlySet<string>;
  /** Native sessions of those threads, as `<provider>:<native ID>`. */
  readonly threadSessions: ReadonlySet<string>;
  readonly worktrees: readonly string[];
  readonly branches: ReadonlySet<string>;
  /** Every checkout of the repo, so a branch of another repo with the same name does not match. */
  readonly checkouts: readonly string[];
  /** Sessions without a change since then are too old for the epic. */
  readonly sinceMs: number;
  /**
   * A session without a change since then only matches by thread, worktree or branch, as a mention needs a
   * search through its prompt. All of them can match by a mention without it.
   */
  readonly mentionsSinceMs?: number;
  /** Called by `list` for each thing that it could not read, as sessions can be missing then. */
  readonly onUnreadable?: OnUnreadable;
}

/** A session as its provider stores it. It never leaves the server in this form. */
export interface SessionRecord {
  readonly nativeId: string;
  readonly cwd: string | null;
  readonly branch: string | null;
  readonly title: string | null;
  /** The start of the first message of the user. */
  readonly prompt: string;
  readonly updatedMs: number;
  /** The sessions of other providers that are this one, as `<provider>:<native ID>`, the latest first. */
  readonly natives?: readonly string[];
  /** When its provider knows that it waits for an answer of the user. Not every provider does. */
  readonly question?: OpenQuestion | null;
}

/** A question or a permission that nobody has answered yet. */
export interface OpenQuestion {
  readonly id: string;
  readonly ts: string;
}

export interface MatchedSession extends SessionRecord {
  readonly matchType: MatchType;
  /** The sessions of other providers that a thread in T3 Code consists of. */
  readonly parts?: readonly { readonly provider: SessionProvider; readonly nativeId: string; readonly cwd: string | null }[];
}

/** When a session of a node last changed. */
export interface SessionActivity {
  /** The opaque ID. */
  readonly id: string;
  readonly provider: SessionProvider;
  readonly matchType: MatchType;
  readonly updatedMs: number;
  /** As in `SessionRecord`. */
  readonly question?: OpenQuestion | null;
}

export interface SessionTail {
  readonly entries: SessionEntry[];
  /** The entries replace all earlier ones. */
  readonly reset: boolean;
  /** Belongs to the adapter. The next call gets it back. */
  readonly cursor: unknown;
}

/** One provider. Every session ID here is the native one. */
export interface SessionAdapter {
  readonly provider: SessionProvider;
  /** Why ending the process of `send` does not end the turn. Without it, Kaiba can stop the turn. */
  readonly noInterrupt?: string;
  list(node: NodeQuery): Promise<MatchedSession[]>;
  /**
   * The latest entries, or those since `cursor`. Null when the session is gone. With `onlyLast`, only the
   * last one matters, so a few are enough.
   */
  tail(sessionId: string, cursor: unknown, onlyLast?: boolean): Promise<SessionTail | null>;
  sendMode(sessionId: string): Promise<SendSupport>;
  /** Whether a process holds the session, or null when that is unknown. */
  isHeld(sessionId: string): Promise<boolean | null>;
  /** The model that the session runs with, or null when that is unknown. */
  model?(sessionId: string): Promise<string | null>;
  /** Resolves when the agent has taken the message. A `when-idle` adapter resumes the session. */
  send(sessionId: string, text: string, signal: AbortSignal): Promise<void>;
}

/** An error with a message that the page may show. */
export class SendError extends Error {
  override name = "SendError";
}

/** Nothing was sent, and a later try can work. */
export class NotReadyError extends SendError {
  override name = "NotReadyError";
}

/** So many rows of a database have an entry among them, even when some are empty. */
export const LAST_ROWS = 20;
const MAX_ENTRY_CHARS = 8_000;
const MAX_TOOL_CHARS = 300;
/** Longer text is cut before the search for secrets, far behind the last character that is sent. */
const MAX_REDACT_CHARS = 64_000;

/** The only way from a transcript to the page. Null for an entry without text. */
export function toEntry(
  id: string,
  role: SessionEntry["role"],
  raw: string,
  ts: string | null,
): SessionEntry | null {
  const shown = raw.slice(0, MAX_REDACT_CHARS);
  // The line that Kaiba puts first is for the agent, not for the reader of its chat.
  const text = redactSecrets(role === "user" ? withoutOrigin(shown.trimStart()) : shown).trim();
  if (text.length === 0) return null;
  const max = role === "tool" ? MAX_TOOL_CHARS : MAX_ENTRY_CHARS;
  return { id, role, text: text.slice(0, max), truncated: text.length > max, ts };
}

/** Fields that say what a tool works on, the most readable first. */
const TOOL_FIELDS = [
  "description",
  "toolSummary",
  "file_path",
  "filePath",
  "path",
  "pattern",
  "query",
  "url",
  "command",
  "CommandLine",
];

/** `Read: src/main.ts`. The input of a tool can hold whole files, so only one short field is used. */
export function toolText(name: string, input: unknown): string {
  const fields = asRecord(input);
  const detail = TOOL_FIELDS.map((field) => fields?.[field]).find(
    (value): value is string => typeof value === "string" && value.trim().length > 0,
  );
  if (!detail) return name;
  // Before the lines are joined: they show where a value ends.
  const shown = redactSecrets(detail.slice(0, MAX_REDACT_CHARS));
  return `${name}: ${shown.trim().replace(/\s+/g, " ")}`;
}

/** Whether the prompt of a session matters to find the sessions of the node. */
export const canMention = (updatedMs: number, { mentionsSinceMs = 0 }: NodeQuery): boolean =>
  updatedMs >= mentionsSinceMs;

export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

const MODEL = /^[^\p{C}<>]{1,200}$/u;

/** The name of a model as a provider stores it. Null for anything else, as `<synthetic>` of Claude Code. */
export const asModel = (value: unknown): string | null => {
  const model = asString(value);
  return model && MODEL.test(model) ? model : null;
};

export function parseRecord(json: string): Record<string, unknown> | null {
  try {
    return asRecord(JSON.parse(json));
  } catch {
    return null;
  }
}

/** The entries that are new or have changed, for a provider that keeps its messages in a database. */
export function changedEntries(entries: readonly SessionEntry[], cursor: unknown): SessionTail {
  const sent = cursor instanceof Map ? (cursor as Map<string, string>) : null;
  const next = new Map(entries.map((entry) => [entry.id, `${entry.truncated}:${entry.text}`]));
  return {
    entries: entries.filter(({ id }) => sent?.get(id) !== next.get(id)),
    reset: sent === null,
    cursor: next,
  };
}
