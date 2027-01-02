import { createHash } from "node:crypto";
import {
  type AgentSession,
  MATCH_TYPES,
  type MatchType,
  type SessionDelivery,
  type SessionEntry,
  type SessionProvider,
  type SessionState,
} from "../../src/shared/sessions.ts";
import { type EpicState, ORCHESTRATOR_NODE } from "../../src/shared/contracts.ts";
import { roleOf } from "../../src/shared/role.ts";
import type { Config } from "../config.ts";
import type { SessionPlaces } from "../chat-files/find.ts";
import type { KaibaDb } from "../db.ts";
import type {
  MatchedSession,
  NodeQuery,
  SessionActivity,
  SessionAdapter,
  SessionTail,
} from "./adapter.ts";
import { createAntigravityAdapter } from "./antigravity.ts";
import { findCheckouts, isOwnBranch, type NodeCheckouts } from "./checkouts.ts";
import { createClaudeAdapter } from "./claude.ts";
import { createCodexAdapter } from "./codex.ts";
import { createTrackedCli } from "./processes.ts";
import type { OnUnreadable } from "./database.ts";
import {
  DeliveryQueue,
  type DeliveryQueueOptions,
  type DeliveryWatch,
  type InterruptResult,
} from "./delivery.ts";
import { createOpenCodeAdapter } from "./opencode.ts";
import { redactSecrets } from "./redact.ts";
import type { AdapterOptions } from "./resume.ts";
import { createT3CodeAdapter, type T3CodeAdapter } from "./t3code.ts";
import { joinThreads } from "./threads.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** For an epic that does not say when it started. */
const DEFAULT_AGE_MS = 30 * DAY_MS;
/** One of these is a session of the node, and not only one that talks about it. */
const STRONG_TYPES = MATCH_TYPES.filter((type) => type !== "mention");
const MAX_SESSIONS = 50;
const MAX_TITLE_CHARS = 200;
/** Git runs at most this often for the activity of a node. */
const CHECKOUTS_TTL_MS = 5 * 60 * 1000;

export interface FoundSession {
  readonly adapter: SessionAdapter;
  readonly session: MatchedSession;
}

interface KnownSession {
  readonly adapter: SessionAdapter;
  readonly nativeId: string;
  readonly places: SessionPlaces;
}

export interface SessionServiceOptions {
  readonly db: KaibaDb;
  readonly adapters: readonly SessionAdapter[];
  /** Also one of `adapters`, when T3 Code is on. */
  readonly t3?: T3CodeAdapter | null;
  readonly env?: AdapterOptions["env"];
  readonly delivery?: DeliveryQueueOptions;
  readonly now?: () => number;
  readonly gitTimeoutMs?: number;
  /** The ID of the thread of a node in T3 Code, when something else than its events and handoff says it. */
  readonly linkedThread?: (epicId: string, nodeId: string) => string | null;
  /** The ID of the thread in T3 Code of the agent that runs the epic, or null. */
  readonly orchestratorThread?: (state: EpicState) => string | null;
}

/** Clients only see its IDs. It knows a session after it listed the node of that session. */
export class SessionService {
  readonly #options: SessionServiceOptions;
  readonly #now: () => number;
  readonly #known = new Map<string, KnownSession>();
  readonly #queue: DeliveryQueue;
  readonly #checkouts = new Map<string, { at: number; found: Promise<NodeCheckouts> }>();

  constructor(options: SessionServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#queue = new DeliveryQueue(options.delivery);
  }

  /** Null without such a node. The node `orchestrator` has the session of the agent that runs the epic. */
  async list(epicId: string, nodeId: string): Promise<AgentSession[] | null> {
    const node = await this.#query(epicId, nodeId);
    return node && this.#describe(node, nodeId === ORCHESTRATOR_NODE ? ["thread"] : MATCH_TYPES);
  }

  /** The next reading asks Git again. */
  forgetCheckouts(): void {
    this.#checkouts.clear();
  }

  /**
   * As `list`, without the sessions that only mention the node. `isComplete` is false when something could
   * not be read, so there can be more of them.
   */
  async strongMatches(
    epicId: string,
    nodeId: string,
  ): Promise<{ sessions: AgentSession[]; isComplete: boolean } | null> {
    let isComplete = true;
    const onUnreadable = () => {
      isComplete = false;
    };
    const node = await this.#query(epicId, nodeId, { onUnreadable });
    if (!node) return null;
    const query = { ...node, mentionsSinceMs: Number.POSITIVE_INFINITY, onUnreadable };
    const sessions = await this.#describe(query, STRONG_TYPES);
    return { sessions, isComplete };
  }

  /**
   * When each session of a node last changed, and the providers that could not be read completely. One that
   * only mentions the node is none of its sessions. It looks at no process, so it can run all the time. Null
   * without such a node.
   */
  async activity(
    epicId: string,
    nodeId: string,
  ): Promise<{ sessions: SessionActivity[]; failed: SessionProvider[] } | null> {
    const { adapters } = this.#options;
    const failed = new Set<SessionProvider>();
    const node = await this.#query(epicId, nodeId, {
      maxAgeMs: CHECKOUTS_TTL_MS,
      // Worktrees, branches and threads are those of all providers.
      onUnreadable: () => {
        for (const { provider } of adapters) failed.add(provider);
      },
    });
    if (!node) return null;
    const query = { ...node, mentionsSinceMs: Number.POSITIVE_INFINITY };
    const found = await this.#find(query, ({ provider }) => failed.add(provider));
    const sessions = found.flatMap(({ adapter, session }): SessionActivity[] => {
      const { matchType, updatedMs, question = null } = session;
      if (!Number.isFinite(updatedMs) || matchType === "mention") return [];
      return [{ id: this.#remember({ adapter, session }, query), provider: adapter.provider, matchType, updatedMs, question }];
    });
    return { sessions, failed: [...failed] };
  }

  /** The matches of every provider. One that fails does not hide the others. */
  async #find(node: NodeQuery, onFailure?: (adapter: SessionAdapter) => void): Promise<FoundSession[]> {
    const lists = await Promise.all(
      this.#options.adapters.map(async (adapter): Promise<FoundSession[]> => {
        const onUnreadable: OnUnreadable = (error) => {
          node.onUnreadable?.(error);
          onFailure?.(adapter);
        };
        try {
          const sessions = await adapter.list({ ...node, onUnreadable });
          return sessions.map((session) => ({ adapter, session }));
        } catch (error) {
          onUnreadable(error);
          return [];
        }
      }),
    );
    return joinThreads(lists.flat());
  }

  /** The last entry of a known session, or null when there is none. Throws when it cannot be read. */
  async lastEntry(id: string): Promise<SessionEntry | null> {
    const session = this.#known.get(id);
    if (!session) return null;
    const tail = await session.adapter.tail(session.nativeId, null, true);
    if (!tail) throw new Error(`A session of ${session.adapter.provider} cannot be read`);
    return tail.entries.at(-1) ?? null;
  }

  #remember({ adapter, session }: FoundSession, { epicId, issue }: NodeQuery): string {
    const { nativeId, cwd, parts = [], matchType } = session;
    const id = opaqueId(adapter.provider, nativeId);
    const sessions = [{ provider: adapter.provider, nativeId, cwd }, ...parts];
    // One that only mentions an issue is not its agent. Another node can have the same session.
    const before = (this.#known.get(id)?.places.nodes ?? []).filter((node) => node.epicId !== epicId || node.issue !== issue);
    const nodes = issue === null || matchType === "mention" ? before : [...before, { epicId, issue }];
    this.#known.set(id, { adapter, nativeId, places: { id, sessions, nodes } });
    return id;
  }

  /** Where the files are that this session can show, or null for an unknown one. */
  places(id: string): SessionPlaces | null {
    return this.#known.get(id)?.places ?? null;
  }

  allPlaces(): SessionPlaces[] {
    return [...this.#known.values()].map(({ places }) => places);
  }

  async #describe(node: NodeQuery, types: readonly MatchType[] = MATCH_TYPES): Promise<AgentSession[]> {
    const matches = (await this.#find(node))
      .filter(({ session }) => types.includes(session.matchType))
      .sort(
        ({ session: a }, { session: b }) =>
          MATCH_TYPES.indexOf(a.matchType) - MATCH_TYPES.indexOf(b.matchType) ||
          b.updatedMs - a.updatedMs,
      )
      .slice(0, MAX_SESSIONS);
    return Promise.all(
      matches.map(async ({ adapter, session }) => {
        const { nativeId, title, matchType, branch, updatedMs } = session;
        const id = this.#remember({ adapter, session }, node);
        const shownTitle = title && redactSecrets(title).slice(0, MAX_TITLE_CHARS);
        const [support, held, model] = await Promise.all([
          adapter.sendMode(nativeId),
          adapter.isHeld(nativeId),
          modelOf(adapter, nativeId),
        ]);
        return {
          id,
          provider: adapter.provider,
          title: shownTitle,
          role: roleOf(shownTitle),
          matchType,
          branch,
          updatedAt: new Date(updatedMs).toISOString(),
          held,
          model,
          ...support,
        };
      }),
    );
  }

  has(id: string): boolean {
    return this.#known.has(id);
  }

  async tail(id: string, cursor: unknown): Promise<SessionTail | null> {
    const session = this.#known.get(id);
    return session ? session.adapter.tail(session.nativeId, cursor) : null;
  }

  async state(id: string): Promise<SessionState | null> {
    const session = this.#known.get(id);
    if (!session) return null;
    const { adapter, nativeId } = session;
    const [support, held, model] = await Promise.all([
      adapter.sendMode(nativeId),
      adapter.isHeld(nativeId),
      modelOf(adapter, nativeId),
    ]);
    // Both after the last `await`, so they describe the same moment.
    const deliveries = this.#queue.list(id);
    return { ...support, held, model, deliveries, interrupt: this.#queue.interruptOf(id, adapter, held) };
  }

  /** Null when too many messages already wait for the session. */
  send(id: string, text: string, watch?: DeliveryWatch): SessionDelivery | null {
    const session = this.#known.get(id);
    return session ? this.#queue.add(id, session.adapter, session.nativeId, text, watch) : null;
  }

  /** Whether `send` would take a message now. */
  hasRoom(id: string): boolean {
    return this.#known.has(id) && this.#queue.hasRoom(id);
  }

  /** Withdraws a waiting message, or stops the turn that Kaiba runs for it. */
  interrupt(id: string, deliveryId: string): InterruptResult {
    return this.#queue.interrupt(id, deliveryId);
  }

  stop(): Promise<void> {
    return this.#queue.stop();
  }

  /** `maxAgeMs` is how old the answers of Git can be. */
  async #query(
    epicId: string,
    nodeId: string,
    { maxAgeMs = 0, onUnreadable }: { maxAgeMs?: number; onUnreadable?: OnUnreadable } = {},
  ): Promise<NodeQuery | null> {
    const { db, t3 } = this.#options;
    const meta = db.getEpicMeta(epicId);
    if (meta && nodeId === ORCHESTRATOR_NODE) return this.#orchestratorQuery(meta.state, onUnreadable);
    const node = meta && Object.hasOwn(meta.state.nodes, nodeId) ? meta.state.nodes[nodeId] : null;
    if (!meta || !node) return null;
    const { epic, nodes } = meta.state;
    const issue = issueKey(nodeId);
    const handoffs = db.getEpicDetail(epicId)?.handoffs ?? [];
    const threadIds = new Set(
      [
        node.thread?.url,
        encodeURIComponent(this.#options.linkedThread?.(epicId, nodeId) ?? ""),
        ...handoffs.filter((handoff) => handoff.issue === issue).map(({ thread_url }) => thread_url),
      ].flatMap((url) => (url ? threadIdsOf(url) : [])),
    );
    const defaultBranch = epic.default_branch ?? null;
    const [links, own] = await Promise.all([
      t3 && threadIds.size > 0 ? t3.resolveThreads(threadIds, onUnreadable) : null,
      this.#findCheckouts(meta.source_dir, node.pr?.head_sha ?? null, defaultBranch, maxAgeMs),
    ]);
    if (own.error !== undefined) onUnreadable?.(own.error);
    const linkedBranches = links?.branches.filter((branch) => isOwnBranch(branch, defaultBranch));
    return {
      nodeId,
      issue,
      issues: Object.keys(nodes).flatMap((id) => issueKey(id) ?? []),
      epicId,
      epicIssue: epic.issue,
      epicRepo: epic.repo,
      threadIds,
      threadSessions: new Set(links?.sessions),
      worktrees: [...own.worktrees, ...(links?.worktrees ?? [])],
      branches: new Set([...own.branches, ...(linkedBranches ?? [])]),
      checkouts: own.checkouts,
      sinceMs: this.#startOf(meta.state),
    };
  }

  #startOf({ epic }: EpicState): number {
    return epic.started_at ? Date.parse(epic.started_at) - DAY_MS : this.#now() - DEFAULT_AGE_MS;
  }

  /** Only by its thread: the worktrees, branches and prompts of an epic lead to the agents of its nodes. */
  async #orchestratorQuery(state: EpicState, onUnreadable?: OnUnreadable): Promise<NodeQuery> {
    const { epic_id: epicId, epic } = state;
    const { t3, orchestratorThread } = this.#options;
    const thread = orchestratorThread?.(state) ?? null;
    const threadIds = new Set(thread === null ? [] : [thread]);
    const links = t3 && thread !== null ? await t3.resolveThreads(threadIds, onUnreadable) : null;
    return {
      nodeId: ORCHESTRATOR_NODE,
      issue: null,
      issues: [],
      epicId,
      epicIssue: epic.issue,
      epicRepo: epic.repo,
      threadIds,
      threadSessions: new Set(links?.sessions),
      worktrees: [],
      branches: new Set(),
      checkouts: [],
      sinceMs: this.#startOf(state),
      mentionsSinceMs: Number.POSITIVE_INFINITY,
    };
  }

  #findCheckouts(dir: string, headSha: string | null, defaultBranch: string | null, maxAgeMs: number) {
    const { env = {}, gitTimeoutMs } = this.#options;
    const find = () => findCheckouts(dir, headSha, defaultBranch, env, gitTimeoutMs);
    if (maxAgeMs === 0) return find();
    const now = this.#now();
    for (const [key, { at }] of this.#checkouts) if (now - at >= maxAgeMs) this.#checkouts.delete(key);
    const key = JSON.stringify([dir, headSha, defaultBranch]);
    const known = this.#checkouts.get(key) ?? { at: now, found: find() };
    this.#checkouts.set(key, known);
    return known.found.then((found) => {
      // Only an answer of Git is worth keeping.
      if (found.error !== undefined && this.#checkouts.get(key) === known) this.#checkouts.delete(key);
      return found;
    });
  }
}

/** The adapters of all providers, each with its fixed root. */
export function createSessionService(
  config: Config,
  db: KaibaDb,
  more: Pick<AdapterOptions, "run"> & Pick<SessionServiceOptions, "delivery" | "linkedThread" | "orchestratorThread"> = {},
): SessionService {
  const { sessionRoots: roots, env, procDir } = config;
  const options: AdapterOptions = { env, procDir, run: more.run ?? createTrackedCli(config.epicGate) };
  const t3 = roots.t3code ? createT3CodeAdapter(roots.t3code, options) : null;
  const adapters: SessionAdapter[] = [
    createClaudeAdapter(roots.claudeAgent, options),
    createCodexAdapter(roots.codex, options),
    createOpenCodeAdapter(roots.opencode, options),
    createAntigravityAdapter(roots.antigravity, options),
  ];
  if (t3) adapters.push(t3);
  return new SessionService({
    db,
    adapters,
    t3,
    env,
    delivery: more.delivery,
    linkedThread: (epicId, nodeId) => more.linkedThread?.(epicId, nodeId) ?? null,
    orchestratorThread: (state) => more.orchestratorThread?.(state) ?? null,
  });
}

/** Only shown, so one that cannot be read is unknown and stops nothing. */
const modelOf = (adapter: SessionAdapter, nativeId: string): Promise<string | null> =>
  adapter.model?.(nativeId).catch(() => null) ?? Promise.resolve(null);

function opaqueId(provider: string, nativeId: string): string {
  return createHash("sha256").update(`${provider}\0${nativeId}`).digest("hex").slice(0, 32);
}

function issueKey(nodeId: string): string | null {
  return nodeId.startsWith("issue:") ? nodeId.slice("issue:".length) : null;
}

/** `t3-thread://v2/<environment>/<thread>`, whose thread can have an encoded and a raw form. */
function threadIdsOf(url: string): string[] {
  const last = url.split("/").at(-1) ?? "";
  if (last === "") return [];
  try {
    return [last, decodeURIComponent(last)];
  } catch {
    return [last];
  }
}
