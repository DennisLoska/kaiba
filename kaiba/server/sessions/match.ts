import { existsSync } from "node:fs";
import { sep } from "node:path";
import type { MatchType, SessionProvider } from "../../src/shared/sessions.ts";
import { canMention, type MatchedSession, type NodeQuery, type SessionRecord } from "./adapter.ts";

/** A shorter thread ID, such as `43`, could be in any prompt. */
const MIN_THREAD_ID_LENGTH = 16;

/** The first of thread, worktree, branch and mention that ties the session to the node. */
export function matchType(
  provider: SessionProvider,
  session: SessionRecord,
  node: NodeQuery,
): MatchType | null {
  if (matchesThread(provider, session, node)) return "thread";
  const { cwd, branch } = session;
  if (cwd !== null && isInsideAny(cwd, node.worktrees)) return "worktree";
  if (branch !== null && node.branches.has(branch) && isOfRepo(cwd, node)) return "branch";
  if (!canMention(session.updatedMs, node)) return null;
  return quotesThread(session.prompt, node) || mentionsNode(session.prompt, node) ? "mention" : null;
}

export function matchSessions(
  provider: SessionProvider,
  sessions: readonly SessionRecord[],
  node: NodeQuery,
): MatchedSession[] {
  return sessions.flatMap((session) => {
    const type = matchType(provider, session, node);
    return type ? [{ ...session, matchType: type }] : [];
  });
}

function matchesThread(provider: SessionProvider, session: SessionRecord, node: NodeQuery): boolean {
  if (node.threadIds.has(session.nativeId)) return true;
  return node.threadSessions.has(`${provider}:${session.nativeId}`);
}

/**
 * T3 Code names the sender of a prompt, so a prompt with the thread of the node is mostly one that the
 * node sent to another agent. It must not rank above the session of the node itself.
 */
function quotesThread(prompt: string, node: NodeQuery): boolean {
  return [...node.threadIds].some((id) => id.length >= MIN_THREAD_ID_LENGTH && prompt.includes(id));
}

export function isInsideAny(path: string, dirs: readonly string[]): boolean {
  return dirs.some((dir) => path === dir || path.startsWith(dir + sep));
}

/** A folder that no longer exists was most likely a worktree that has been removed. */
function isOfRepo(cwd: string | null, node: NodeQuery): boolean {
  return cwd === null || isInsideAny(cwd, node.checkouts) || !existsSync(cwd);
}

/**
 * An assignment names its own issue before the others, and the prompt of a coordinator names many. So
 * only the first issue of the epic in the prompt counts.
 */
function mentionsNode(prompt: string, node: NodeQuery): boolean {
  if (node.issue === null) return false;
  const text = prompt.toLowerCase();
  const namesEpic =
    text.includes(node.epicId) || issueIndex(text, `${node.epicIssue}`, node.epicRepo) !== -1;
  if (!namesEpic) return false;
  const index = issueIndex(text, node.issue, null);
  if (index === -1) return false;
  return node.issues.every((issue) => {
    const other = issue === node.issue ? -1 : issueIndex(text, issue, null);
    return other === -1 || other > index;
  });
}

/** Where `#43`, `issue 43` or `/issues/43` is, or a key such as `abc-12`. -1 without any of them. */
function issueIndex(text: string, issue: string, repo: string | null): number {
  // The key is a slug, so a dot is its only special character.
  const key = issue.replaceAll(".", "\\.");
  const pattern = /^\d+$/.test(issue)
    ? new RegExp(`(?:#|\\bissues?(?: key)?[/:#\\s-]{1,3}["'\`]?)${key}(?!\\d)`)
    : new RegExp(`(?<![a-z0-9])${key}(?![a-z0-9])`);
  const index = text.search(pattern);
  if (index !== -1 || repo === null) return index;
  return text.indexOf(`${repo}/issues/${issue}`);
}
