import { createHash } from "node:crypto";
import {
  type AgentSession,
  MATCH_TYPES,
  type SessionDelivery,
  type SessionState,
} from "../../src/shared/sessions.ts";
import type { Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import type { NodeQuery, SessionAdapter, SessionTail } from "./adapter.ts";
import { createAntigravityAdapter } from "./antigravity.ts";
import { findCheckouts, isOwnBranch } from "./checkouts.ts";
import { createClaudeAdapter } from "./claude.ts";
import { createCodexAdapter } from "./codex.ts";
import { DeliveryQueue, type DeliveryQueueOptions, type InterruptResult } from "./delivery.ts";
import { createOpenCodeAdapter } from "./opencode.ts";
import { redactSecrets } from "./redact.ts";
import type { AdapterOptions } from "./resume.ts";
import { createT3CodeAdapter, type T3CodeAdapter } from "./t3code.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** For an epic that does not say when it started. */
const DEFAULT_AGE_MS = 30 * DAY_MS;
const MAX_SESSIONS = 50;
const MAX_TITLE_CHARS = 200;

interface KnownSession {
  readonly adapter: SessionAdapter;
  readonly nativeId: string;
}

export interface SessionServiceOptions {
  readonly db: KaibaDb;
  readonly adapters: readonly SessionAdapter[];
  /** Also one of `adapters`, when T3 Code is on. */
  readonly t3?: T3CodeAdapter | null;
  readonly env?: AdapterOptions["env"];
  readonly delivery?: DeliveryQueueOptions;
  readonly now?: () => number;
}

/** Clients only see its IDs. It knows a session after it listed the node of that session. */
export class SessionService {
  readonly #options: SessionServiceOptions;
  readonly #now: () => number;
  readonly #known = new Map<string, KnownSession>();
  readonly #queue: DeliveryQueue;

  constructor(options: SessionServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#queue = new DeliveryQueue(options.delivery);
  }

  /** Null without such a node. */
  async list(epicId: string, nodeId: string): Promise<AgentSession[] | null> {
    const node = await this.#query(epicId, nodeId);
    if (!node) return null;
    const lists = await Promise.all(
      this.#options.adapters.map(async (adapter) =>
        (await adapter.list(node)).map((session) => ({ adapter, session })),
      ),
    );
    const matches = lists
      .flat()
      .sort(
        ({ session: a }, { session: b }) =>
          MATCH_TYPES.indexOf(a.matchType) - MATCH_TYPES.indexOf(b.matchType) ||
          b.updatedMs - a.updatedMs,
      )
      .slice(0, MAX_SESSIONS);
    return Promise.all(
      matches.map(async ({ adapter, session }) => {
        const { nativeId, title, matchType, branch, updatedMs } = session;
        const id = opaqueId(adapter.provider, nativeId);
        this.#known.set(id, { adapter, nativeId });
        const [support, held] = await Promise.all([adapter.sendMode(nativeId), adapter.isHeld(nativeId)]);
        return {
          id,
          provider: adapter.provider,
          title: title && redactSecrets(title).slice(0, MAX_TITLE_CHARS),
          matchType,
          branch,
          updatedAt: new Date(updatedMs).toISOString(),
          held,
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
    const [support, held] = await Promise.all([adapter.sendMode(nativeId), adapter.isHeld(nativeId)]);
    // Both after the last `await`, so they describe the same moment.
    const deliveries = this.#queue.list(id);
    return { ...support, held, deliveries, interrupt: this.#queue.interruptOf(id, adapter, held) };
  }

  /** Null when too many messages already wait for the session. */
  send(id: string, text: string): SessionDelivery | null {
    const session = this.#known.get(id);
    return session ? this.#queue.add(id, session.adapter, session.nativeId, text) : null;
  }

  /** Withdraws a waiting message, or stops the turn that Kaiba runs for it. */
  interrupt(id: string, deliveryId: string): InterruptResult {
    return this.#queue.interrupt(id, deliveryId);
  }

  stop(): Promise<void> {
    return this.#queue.stop();
  }

  async #query(epicId: string, nodeId: string): Promise<NodeQuery | null> {
    const { db, t3, env = {} } = this.#options;
    const meta = db.getEpicMeta(epicId);
    const node = meta && Object.hasOwn(meta.state.nodes, nodeId) ? meta.state.nodes[nodeId] : null;
    if (!meta || !node) return null;
    const { epic, nodes } = meta.state;
    const issue = issueKey(nodeId);
    const handoffs = db.getEpicDetail(epicId)?.handoffs ?? [];
    const threadIds = new Set(
      [node.thread?.url, ...handoffs.filter((handoff) => handoff.issue === issue).map(({ thread_url }) => thread_url)]
        .flatMap((url) => (url ? threadIdsOf(url) : [])),
    );
    const defaultBranch = epic.default_branch ?? null;
    const [links, own] = await Promise.all([
      t3 && threadIds.size > 0 ? t3.resolveThreads(threadIds) : null,
      findCheckouts(meta.source_dir, node.pr?.head_sha ?? null, defaultBranch, env),
    ]);
    const linkedBranches = links?.branches.filter((branch) => isOwnBranch(branch, defaultBranch));
    const startedMs = epic.started_at ? Date.parse(epic.started_at) - DAY_MS : null;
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
      sinceMs: startedMs ?? this.#now() - DEFAULT_AGE_MS,
    };
  }
}

/** The adapters of all providers, each with its fixed root. */
export function createSessionService(
  config: Config,
  db: KaibaDb,
  overrides: Pick<AdapterOptions, "run"> & Pick<SessionServiceOptions, "delivery"> = {},
): SessionService {
  const { sessionRoots: roots, env, procDir } = config;
  const options: AdapterOptions = { env, procDir, run: overrides.run };
  const t3 = roots.t3code ? createT3CodeAdapter(roots.t3code, options) : null;
  const adapters: SessionAdapter[] = [
    createClaudeAdapter(roots.claudeAgent, options),
    createCodexAdapter(roots.codex, options),
    createOpenCodeAdapter(roots.opencode, options),
    createAntigravityAdapter(roots.antigravity, options),
  ];
  if (t3) adapters.push(t3);
  return new SessionService({ db, adapters, t3, env, delivery: overrides.delivery });
}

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
