import type { EpicNode, NodeType } from "../../shared/contracts.ts";
import {
  type AgentSession,
  MATCH_TYPES,
  type MatchType,
  type SessionEntry,
  type SessionProvider,
} from "../../shared/sessions.ts";
import { AGENT_LABELS } from "../dashboard/world.ts";

/** Never below `MAX_TAIL_ENTRIES`, or a new stream would lose entries at once. */
export const MAX_LOG_ENTRIES = 300;

export const PROVIDER_LABELS: Record<SessionProvider, string> = {
  ...AGENT_LABELS,
  t3code: "T3 Code",
};

export const sessionName = ({ provider, title }: Pick<AgentSession, "provider" | "title">) =>
  title ? `${PROVIDER_LABELS[provider]} · ${title}` : PROVIDER_LABELS[provider];

export const MATCH_LABELS: Record<MatchType, string> = {
  thread: "This node's agent",
  worktree: "Same worktree",
  branch: "Same branch",
  mention: "Only mentions this node",
};

export type Activity = "sending" | "held" | "free" | "unknown";

export const ACTIVITY_LABELS: Record<Activity, string> = {
  sending: "Working on your message",
  held: "In use",
  free: "Free",
  unknown: "State unknown",
};

/** The turn that Kaiba runs holds the session too, so sending comes first. */
export function activityOf(held: boolean | null, isSending: boolean): Activity {
  if (isSending) return "sending";
  return held === null ? "unknown" : held ? "held" : "free";
}

const AGENT_NODES: readonly NodeType[] = ["issue", "scout", "architect"];

export function canHaveAgent(node: EpicNode | undefined): boolean {
  return node !== undefined && (AGENT_NODES.includes(node.type) || node.thread !== undefined);
}

/**
 * A running session wins over a free one, and then the agent of the node over a newer session: a
 * reviewer in the same worktree is often newer.
 */
export function defaultSession(sessions: readonly AgentSession[]): AgentSession | undefined {
  return sessions.toSorted(byFit)[0];
}

/** The session to offer when the chosen one is free, but another one of the node is in use. */
export function otherInUse(
  sessions: readonly AgentSession[],
  chosen: AgentSession,
): AgentSession | undefined {
  // Null means that Kaiba cannot tell, and `live` that the agent reads along. Neither is free.
  if (chosen.held !== false || chosen.sendMode === "live") return undefined;
  return defaultSession(
    sessions.filter(({ id, held, matchType }) => id !== chosen.id && held && matchType !== "mention"),
  );
}

function byFit(a: AgentSession, b: AgentSession): number {
  const isMention = (session: AgentSession) => Number(session.matchType === "mention");
  const isLive = (session: AgentSession) => Number(session.sendMode === "live");
  const isRunning = (session: AgentSession) => Number(session.held === true || isLive(session));
  const strength = (session: AgentSession) => MATCH_TYPES.indexOf(session.matchType);
  return (
    isMention(a) - isMention(b) ||
    isRunning(b) - isRunning(a) ||
    strength(a) - strength(b) ||
    isLive(b) - isLive(a) ||
    Date.parse(b.updatedAt) - Date.parse(a.updatedAt)
  );
}

export function mergeEntries(
  before: readonly SessionEntry[],
  update: { reset: boolean; entries: readonly SessionEntry[] },
  cap = MAX_LOG_ENTRIES,
): SessionEntry[] {
  // Setting a known key keeps its place.
  const byId = new Map<string, SessionEntry>();
  for (const entry of update.reset ? [] : before) byId.set(entry.id, entry);
  for (const entry of update.entries) byId.set(entry.id, entry);
  return [...byId.values()].slice(-cap);
}

// The fence rule of the kit's Markdown, copied exactly. With another one, a line could count as code
// here and still be rendered as an image there.
const FENCE = /^\s*(?:(`{3,})([^`]*)|(~{3,})(.*))$/;
const IMAGE = /!\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g;

/**
 * Turns images into links, because the kit would load each one from another host, or from Kaiba
 * itself for a relative address. Fenced code stays as it is.
 */
export function withoutImages(markdown: string): string {
  const done: string[] = [];
  let text: string[] = [];
  let marker: string | undefined;
  const flush = () => {
    if (text.length > 0) done.push(linkImages(text.join("\n")));
    text = [];
  };

  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (marker !== undefined) {
      done.push(line);
      if (closes(line, marker)) marker = undefined;
      continue;
    }
    const fence = FENCE.exec(line);
    marker = fence?.[1] ?? fence?.[3];
    if (marker === undefined) {
      text.push(line);
    } else {
      flush();
      done.push(line);
    }
  }
  flush();
  return done.join("\n");
}

function closes(line: string, marker: string): boolean {
  const trimmed = line.trim();
  return trimmed.length >= marker.length && trimmed === marker.charAt(0).repeat(trimmed.length);
}

function linkImages(text: string): string {
  const linked = text.replace(
    IMAGE,
    (_all, alt: string, url: string) => `[Image${alt.trim() ? `: ${alt}` : ""}](${url})`,
  );
  // After the links, because `!![a](b)` has just become a new image. A word joiner (U+2060) parts
  // the two characters of every image that is left.
  const last = linked.lastIndexOf("](");
  return linked.replace(/!\[/g, (found, at: number) => (at < last ? "!\u2060[" : found));
}
