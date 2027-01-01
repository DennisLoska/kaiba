import { open, readFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import type { EpicNode, EpicState, Handoff } from "../../src/shared/contracts.ts";
import type { ThreadLink } from "../../src/shared/truth.ts";
import { listDir, regularDirStat, regularFileStat } from "../fs-util.ts";
import { isInsideAny } from "../sessions/match.ts";
import { inTurns, type T3Reading, type T3Thread } from "../sessions/t3-reader.ts";
import { parsePrUrl, prKey } from "./pr.ts";

/** Far more than a coordinator writes. Its records stand near the start. */
const MAX_RECORD_BYTES = 512 * 1024;
const RECORD_FILE = /^oneshot-.*\.md$/;

/** What the Git directory of an epic says about its threads. */
export interface GitFacts {
  /** The thread IDs of each child by its key, from the records of the coordinator. */
  readonly records: ReadonlyMap<string, ReadonlySet<string>>;
  /** The main checkout and all worktrees. */
  readonly checkouts: readonly string[];
}

export interface FoundLink {
  readonly threadId: string;
  readonly by: ThreadLink;
  /** As the event or the handoff wrote it. */
  readonly url: string | null;
}

/** `issue:43` has the key `43`. Null for a node without an issue. */
export const issueKey = (nodeId: string): string | null =>
  nodeId.startsWith("issue:") ? nodeId.slice("issue:".length) : null;

/** The ID in `t3-thread://v2/<environment>/<thread>`, or null for the URL of another program. */
export function threadIdOf(url: string): string | null {
  const last = /^t3-thread:\/\/v2\/[^/]+\/([^/?#]+)$/.exec(url)?.[1];
  if (last === undefined) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** `epicDir` is `<git dir>/info/epics/<epic>`. */
export async function readGitFacts(epicDir: string, { epic }: EpicState): Promise<GitFacts> {
  const info = dirname(dirname(epicDir));
  const records = new Map<string, Set<string>>();
  if (basename(dirname(epicDir)) !== "epics" || basename(info) !== "info") return { records, checkouts: [] };
  const gitDir = dirname(info);
  const trees = join(gitDir, "worktrees");
  const names = (await regularDirStat(trees)) ? await listDir(trees) : [];

  // A coordinator in a worktree keeps its record there.
  for (const dir of [info, ...names.map((name) => join(trees, name, "info"))]) {
    for (const file of (await listDir(dir)).filter((name) => RECORD_FILE.test(name))) {
      for (const [key, threadId] of childrenIn(await readStart(join(dir, file)), epic)) {
        records.set(key, (records.get(key) ?? new Set()).add(threadId));
      }
    }
  }
  const gitFiles = await Promise.all(
    names.map((name) => readFile(join(trees, name, "gitdir"), "utf8").catch(() => "")),
  );
  const worktrees = gitFiles.flatMap((file) => (file.trim() ? [dirname(file.trim())] : []));
  return { records, checkouts: [dirname(gitDir), ...worktrees] };
}

async function readStart(path: string): Promise<string> {
  if (!(await regularFileStat(path))) return "";
  const file = await open(path, "r").catch(() => null);
  if (!file) return "";
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(MAX_RECORD_BYTES), 0, MAX_RECORD_BYTES, 0);
    return buffer.toString("utf8", 0, bytesRead);
  } catch {
    return "";
  } finally {
    await file.close();
  }
}

/** The key and the thread of each `epic_child` line, when the record is that of this epic. */
export function childrenIn(record: string, epic: Pick<EpicState["epic"], "repo" | "issue">): [string, string][] {
  const ticket = /^epic_ticket:\s*(\S+)/m.exec(record)?.[1];
  if (!ticket || !isTicketOf(ticket, epic)) return [];
  return [...record.matchAll(/^epic_child:\s*#?(\S+)\s(?:.*\s)?thread=(\S+)/gm)].flatMap(([, key = "", thread = ""]) =>
    thread === "none" ? [] : [[key.toLowerCase(), threadIdOf(thread) ?? thread]],
  );
}

/** `#42`, `42`, `owner/repo#42` or the URL of the issue. */
function isTicketOf(ticket: string, { repo, issue }: Pick<EpicState["epic"], "repo" | "issue">): boolean {
  const [, named, number] =
    /^(?:(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+)(?:#|\/issues\/))?#?(\d+)$/.exec(ticket) ?? [];
  return number === `${issue}` && (named === undefined || named.toLowerCase() === repo);
}

/** Every key that stands as `/<key>-` in a branch. A key such as `abc-12` can have a dash itself. */
function keysIn(branch: string): Set<string> {
  const keys = new Set<string>();
  for (const part of branch.toLowerCase().split("/").slice(1)) {
    for (let dash = part.indexOf("-"); dash !== -1; dash = part.indexOf("-", dash + 1)) keys.add(part.slice(0, dash));
  }
  return keys;
}

/** The threads by what ties them to a node. All but `byId` leave out the subagents. */
export interface ThreadIndex {
  readonly byId: T3Reading["byId"];
  /** By `prKey`. */
  readonly byPr: ReadonlyMap<string, readonly T3Thread[]>;
  /** Those with a worktree, by each key that their branch can mean. */
  readonly byKey: ReadonlyMap<string, readonly T3Thread[]>;
}

/** Once for each reading, as there can be many thousand threads. */
export async function indexThreads({ threads, byId }: Pick<T3Reading, "threads" | "byId">): Promise<ThreadIndex> {
  const byPr = new Map<string, T3Thread[]>();
  const byKey = new Map<string, T3Thread[]>();
  const add = (map: Map<string, T3Thread[]>, name: string, thread: T3Thread) => {
    const same = map.get(name);
    if (same) same.push(thread);
    else map.set(name, [thread]);
  };
  await inTurns(threads, (thread) => {
    if (thread.isSubagent) return;
    for (const pr of thread.prs) add(byPr, prKey(pr), thread);
    // Without a worktree, the branch is that of a checkout that other threads use, too.
    if (thread.branch && thread.worktree) for (const key of keysIn(thread.branch)) add(byKey, key, thread);
  });
  return { byId, byPr, byKey };
}

/** The thread of each node whose thread is certain. */
export function linkThreads(
  state: EpicState,
  handoffs: readonly Pick<Handoff, "issue" | "thread_url">[],
  { records, checkouts }: GitFacts,
  { byId, byPr, byKey }: ThreadIndex,
): Map<string, FoundLink> {
  const byUrl = (urls: readonly (string | null | undefined)[], by: ThreadLink): FoundLink[] =>
    urls.flatMap((url) => {
      const threadId = url ? threadIdOf(url) : null;
      return url && threadId !== null && byId.has(threadId) ? [{ threadId, by, url }] : [];
    });
  const byThread = (found: readonly T3Thread[], by: ThreadLink): FoundLink[] =>
    found.map(({ id }) => ({ threadId: id, by, url: null }));

  const find = (id: string, node: EpicNode): FoundLink | null => {
    const key = issueKey(id);
    const pr = node.pr && parsePrUrl(node.pr.url);
    const sources: (() => FoundLink[])[] = [
      () => byUrl([node.thread?.url], "event"),
      () => byUrl(handoffs.filter(({ issue }) => issue === key).map(({ thread_url }) => thread_url), "handoff"),
      () => byThread([...(records.get(key ?? "") ?? [])].flatMap((thread) => byId.get(thread) ?? []), "record"),
      () => byThread((pr && byPr.get(prKey(pr))) ?? [], "pr"),
      // The worktrees are those of the repo of the epic, and another repo can have the same number.
      () =>
        key !== null && (node.repo ?? state.epic.repo) === state.epic.repo
          ? byThread((byKey.get(key) ?? []).filter(({ worktree }) => worktree && isInsideAny(worktree, checkouts)), "branch")
          : [],
    ];
    for (const source of sources) {
      const found = source();
      // Two candidates are no link, and a weaker source cannot decide between them.
      if (new Set(found.map(({ threadId }) => threadId)).size > 1) return null;
      if (found[0]) return found[0];
    }
    return null;
  };
  return new Map(
    Object.entries(state.nodes).flatMap(([id, node]) => {
      const link = find(id, node);
      return link ? [[id, link] as const] : [];
    }),
  );
}

/** The thread that started most of the linked ones, or null when two did so equally often. */
export function findCoordinator(
  links: ReadonlyMap<string, FoundLink>,
  byId: T3Reading["byId"],
): FoundLink | null {
  const votes = new Map<string, FoundLink[]>();
  for (const link of new Map([...links.values()].map((found) => [found.threadId, found])).values()) {
    const from = byId.get(link.threadId)?.launchedFrom;
    if (from) votes.set(from, [...(votes.get(from) ?? []), link]);
  }
  const [first, second] = [...votes].sort(([, a], [, b]) => b.length - a.length);
  if (!first || first[1].length === second?.[1].length || !byId.has(first[0])) return null;
  // It is as certain as the links that it comes from.
  return { threadId: first[0], by: first[1][0]?.by ?? "record", url: null };
}
