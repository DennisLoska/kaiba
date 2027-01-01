import type { EpicDetail, EpicNode, EpicState } from "../../src/shared/contracts.ts";
import type { EpicTruth, NodeThread, NodeTruth } from "../../src/shared/truth.ts";
import type { NodeWait } from "../../src/shared/waits.ts";
import type { Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import { inTurns, type T3Reader, type T3Reading, t3ReaderOf } from "../sessions/t3-reader.ts";
import { isOpenEpic } from "../waits/derive.ts";
import { EpicLog, isDone, syncLog } from "../waits/log.ts";
import { GitHub, type RepoQuestion, type RunGh } from "./github.ts";
import { healthOf } from "./health.ts";
import { findCoordinator, type FoundLink, type GitFacts, indexThreads, issueKey, linkThreads, readGitFacts, type ThreadIndex, threadIdOf } from "./links.ts";
import { latestPr, parsePrUrl, type PrName, prKey, type SeenPr, toChecks, toPrState } from "./pr.ts";
import { type SeenThread, statusOf, toThread } from "./status.ts";

/** For so long, the last answer of a source that cannot be read still counts. */
const KEEP_MS = 10 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** For an epic that does not say when it started. */
const DEFAULT_AGE_MS = 30 * DAY_MS;

export interface TruthOptions {
  readonly config: Pick<Config, "sessionRoots" | "github" | "env" | "waits">;
  readonly db: Pick<KaibaDb, "openEpicIds" | "getEpicMeta" | "getEpicDetail" | "getEpicEventRows">;
  /** The waits of an epic. They use `apply` and `threads` themselves, so those must never ask for them. */
  readonly waits: (state: EpicState) => readonly NodeWait[];
  /** Called when the truth or the health of an epic has changed. */
  readonly publish: (epicId: string) => void;
  readonly now?: () => number;
  /** Tests replace it, so they never ask GitHub. */
  readonly runGh?: RunGh;
  readonly reader?: T3Reader;
}

/** What is observed about an epic, as a layer over its event log. The log and its state never change. */
export interface Truth {
  /** What the API returns beside the state. */
  view(state: EpicState): Pick<EpicDetail, "truth" | "health">;
  /** The stored state with the observed status of each node. */
  apply(state: EpicState): EpicState;
  /** The thread of each node whose thread is known. */
  threads(state: EpicState): ReadonlyMap<string, NodeThread>;
  /** The ID of the thread of a node in T3 Code, or null. */
  linkedThread(epicId: string, nodeId: string): string | null;
  /** All that the event log says about the status of a node now. The summary of its blocker is cut. */
  statusText(state: EpicState, nodeId: string): string | null;
  /** One reading of the sources. Callers during a reading get that one. */
  refresh(): Promise<void>;
  /** Reads the sources now, and then again and again until `stop`. */
  start(): void;
  stop(): Promise<void>;
}

interface EpicMemory {
  links: ReadonlyMap<string, FoundLink>;
  coordinator: FoundLink | null;
}

/** What the last reading of T3 Code says. */
interface SeenThreads extends ThreadIndex {
  /** The latest that any thread knows about each pull request, by `prKey`. */
  readonly prs: ReadonlyMap<string, SeenPr>;
  readonly environment: string;
  readonly at: number;
}

interface SeenNode {
  readonly truth: NodeTruth;
  readonly endedAt: string | null;
  readonly lastRunAt: string | null;
}

const NO_LINKS: EpicMemory = { links: new Map(), coordinator: null };

class LiveTruth implements Truth {
  readonly #options: TruthOptions;
  readonly #now: () => number;
  readonly #reader: T3Reader | null;
  readonly #github: GitHub | null;
  readonly #epics = new Map<string, EpicMemory>();
  readonly #logs = new Map<string, EpicLog>();
  /** What was last published for each epic. */
  readonly #published = new Map<string, string>();
  readonly #stop = new AbortController();
  #reading: SeenThreads | null = null;
  #isT3Unread = false;
  #running: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #started = false;

  constructor(options: TruthOptions) {
    const { config, now = Date.now, runGh, reader } = options;
    const { t3code } = config.sessionRoots;
    this.#options = options;
    this.#now = now;
    this.#reader = reader ?? (t3code === null ? null : t3ReaderOf(t3code));
    this.#github = config.github ? new GitHub({ env: config.env, now, keepMs: KEEP_MS, run: runGh }) : null;
  }

  get #isOn(): boolean {
    return this.#reader !== null || this.#github !== null;
  }

  start(): void {
    // Without a source, the event log says it all.
    if (this.#started || this.#stop.signal.aborted || !this.#isOn) return;
    this.#started = true;
    const loop = () => {
      this.#timer = null;
      void this.refresh().finally(() => {
        if (!this.#stop.signal.aborted) this.#timer = setTimeout(loop, this.#options.config.waits.pollMs);
      });
    };
    loop();
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    this.#reader?.close();
    await this.#running;
  }

  refresh(): Promise<void> {
    if (this.#stop.signal.aborted || !this.#isOn) return this.#running ?? Promise.resolve();
    this.#running ??= this.#read()
      .catch((error) => console.error("kaiba: reading the truth failed:", error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #read(): Promise<void> {
    const { db } = this.#options;
    const ids = db.openEpicIds();
    const open = await Promise.all(
      ids.flatMap((id) => {
        const meta = db.getEpicMeta(id);
        const handoffs = db.getEpicDetail(id)?.handoffs ?? [];
        if (!meta) return [];
        return [readGitFacts(meta.source_dir, meta.state).then((git) => ({ id, state: meta.state, handoffs, git }))];
      }),
    );
    const onGitHub = this.#github?.refresh(questionsFor(open.map(({ state }) => state)), this.#stop.signal);
    if (this.#reader && open.length > 0) {
      const sinceMs = Math.min(
        ...open.map(({ state: { epic } }) =>
          epic.started_at ? Date.parse(epic.started_at) - DAY_MS : this.#now() - DEFAULT_AGE_MS,
        ),
      );
      await this.#readThreads(this.#reader, sinceMs, open.flatMap(namedThreads));
    }
    for (const { id, state, handoffs, git } of open) {
      const reading = this.#threadsNow();
      const links = reading ? linkThreads(state, handoffs, git, reading) : NO_LINKS.links;
      this.#epics.set(id, { links, coordinator: reading && findCoordinator(links, reading.byId) });
    }
    for (const id of this.#epics.keys()) if (!ids.includes(id)) this.#epics.delete(id);
    for (const id of this.#logs.keys()) if (!ids.includes(id)) this.#logs.delete(id);
    await onGitHub;
    if (this.#stop.signal.aborted) return;
    for (const { id } of open) this.#check(id);
  }

  async #readThreads(reader: T3Reader, sinceMs: number, ids: readonly string[]): Promise<void> {
    try {
      const reading = await reader.read(sinceMs, ids);
      if (!reading) throw new Error("There is no database");
      const { environment, at } = reading;
      this.#reading = { ...(await indexThreads(reading)), prs: await prsOf(reading), environment, at };
      this.#isT3Unread = false;
    } catch (error) {
      if (this.#stop.signal.aborted) return;
      // Once until it is gone, as the next reading comes soon.
      if (!this.#isT3Unread) console.error("kaiba: cannot read the threads of T3 Code:", error);
      this.#isT3Unread = true;
    }
  }

  /** The last reading of T3 Code, as long as it counts. */
  #threadsNow(): SeenThreads | null {
    const reading = this.#reading;
    return reading && this.#now() - reading.at <= KEEP_MS ? reading : null;
  }

  /** Publishes an epic if something but the time of the readings has changed. */
  #check(epicId: string): void {
    const state = this.#options.db.getEpicMeta(epicId)?.state;
    if (!state) return;
    const { truth, health } = this.view(state);
    const shown = JSON.stringify([truth, health], (key, value) =>
      key === "read_at" || key === "synced_at" || key === "updated_at" ? undefined : value,
    );
    if (this.#published.get(epicId) === shown) return;
    this.#published.set(epicId, shown);
    this.#options.publish(epicId);
  }

  linkedThread(epicId: string, nodeId: string): string | null {
    return this.#epics.get(epicId)?.links.get(nodeId)?.threadId ?? null;
  }

  statusText(state: EpicState, nodeId: string): string | null {
    return this.#log(state).nodes.get(nodeId)?.status?.last.summary ?? null;
  }

  threads(state: EpicState): ReadonlyMap<string, NodeThread> {
    const { links } = this.#epics.get(state.epic_id) ?? NO_LINKS;
    return new Map(
      [...links].flatMap(([id, link]) => {
        const thread = Object.hasOwn(state.nodes, id) ? this.#thread(link) : null;
        return thread ? [[id, thread.shown] as const] : [];
      }),
    );
  }

  apply(state: EpicState): EpicState {
    if (!this.#isOn || !isOpenEpic(state)) return state;
    return withStatus(state, this.#observe(state));
  }

  view(state: EpicState): Pick<EpicDetail, "truth" | "health"> {
    const { waits, config } = this.#options;
    const seen = this.#observe(state);
    const nodes = Object.fromEntries([...seen].map(([id, { truth }]) => [id, truth]));
    const { coordinator } = this.#epics.get(state.epic_id) ?? NO_LINKS;
    const truth: EpicTruth = {
      nodes,
      coordinator: (coordinator && this.#thread(coordinator)?.shown) ?? null,
      ...this.#sources(state),
    };
    const isOpen = isOpenEpic(state);
    const health = healthOf({
      state: withStatus(state, seen),
      nodes,
      coordinator: truth.coordinator,
      log: this.#log(state),
      waits: isOpen ? waits(state) : [],
      endedAt: (id) => seen.get(id)?.endedAt ?? null,
      lastRunAt: (id) => seen.get(id)?.lastRunAt ?? null,
      isIssueDone: this.#github?.issue(state.epic.repo, state.epic.issue)?.isCompleted ?? false,
      now: this.#now(),
      stuckMs: config.waits.stuckMs,
    });
    return { truth, health };
  }

  #sources(state: EpicState): Pick<EpicTruth, "read_at" | "unread"> {
    if (!isOpenEpic(state)) return { read_at: null, unread: [] };
    const repos = [...questionsFor([state]).keys()];
    const times = [this.#threadsNow()?.at, this.#github?.readAt(repos)].filter((at) => typeof at === "number");
    return {
      read_at: times.length > 0 ? new Date(Math.max(...times)).toISOString() : null,
      unread: [
        ...(this.#isT3Unread ? ["T3 Code"] : []),
        ...repos.filter((repo) => this.#github?.isUnread(repo)).map((repo) => `GitHub for ${repo}`),
      ],
    };
  }

  #observe(state: EpicState): Map<string, SeenNode> {
    const isOpen = isOpenEpic(state);
    const { links } = this.#epics.get(state.epic_id) ?? NO_LINKS;
    const log = this.#log(state);
    return new Map(
      Object.entries(state.nodes).map(([id, node]): [string, SeenNode] => {
        // An epic that is over stays as its log says.
        if (!isOpen || !this.#isOn) {
          const ofEvent: NodeTruth = { status: node.status, reason: "event", thread: null, pr: null };
          return [id, { truth: ofEvent, endedAt: log.nodes.get(id)?.status?.first.ts ?? null, lastRunAt: null }];
        }
        const link = links.get(id);
        const thread = link ? this.#thread(link) : null;
        const logged = log.nodes.get(id)?.status ?? null;
        const named = node.pr ? parsePrUrl(node.pr.url) : this.#ownPr(link, node.repo ?? state.epic.repo);
        const pr = named && this.#pr(named);
        const number = issueNumber(id);
        const issue = number === null ? null : (this.#github?.issue(node.repo ?? state.epic.repo, number) ?? null);
        const { status, reason } = statusOf({ node, logged, thread, pr: node.pr ? pr : null, issue, now: this.#now() });
        const endedAt = { event: logged?.first.ts, pr: pr?.mergedAt, issue: issue?.closedAt, thread: null }[reason];
        return [
          id,
          {
            truth: {
              status,
              reason,
              thread: thread?.shown ?? null,
              pr:
                named && pr
                  ? {
                      number: named.number,
                      url: node.pr?.url ?? `https://github.com/${named.repo}/pull/${named.number}`,
                      state: pr.state,
                      checks: pr.checks,
                      synced_at: pr.syncedAt,
                    }
                  : null,
            },
            endedAt: endedAt ?? null,
            lastRunAt: thread?.lastRunAt ?? null,
          },
        ];
      }),
    );
  }

  #thread({ threadId, by, url }: FoundLink): SeenThread | null {
    const reading = this.#threadsNow();
    const thread = reading?.byId.get(threadId);
    if (!reading || !thread) return null;
    return toThread(thread, url ?? `t3-thread://v2/${reading.environment}/${encodeURIComponent(threadId)}`, by);
  }

  /** The only pull request of the thread in the repo of the node, for a node whose events name none. */
  #ownPr(link: FoundLink | undefined, repo: string): PrName | null {
    const prs = this.#threadsNow()?.byId.get(link?.threadId ?? "")?.prs.filter((pr) => pr.repo === repo) ?? [];
    return prs.length === 1 ? (prs[0] ?? null) : null;
  }

  #pr(name: PrName): SeenPr | null {
    const inThreads = this.#threadsNow()?.prs.get(prKey(name));
    const onGitHub = this.#github?.pr(name);
    return latestPr([inThreads, onGitHub].filter((pr) => pr != null));
  }

  #log(state: EpicState): EpicLog {
    // Nobody needs the log of an epic that is over, and the list has many of them.
    if (!isOpenEpic(state)) return new EpicLog();
    const log = syncLog(this.#logs.get(state.epic_id) ?? null, (from) =>
      this.#options.db.getEpicEventRows(state.epic_id, from),
    );
    this.#logs.set(state.epic_id, log);
    return log;
  }
}

export const createTruth = (options: TruthOptions): Truth => new LiveTruth(options);

/** The threads that are found by an ID, also when they are old or those of a subagent. */
const namedThreads = ({ state, handoffs, git }: {
  state: EpicState;
  handoffs: EpicDetail["handoffs"];
  git: GitFacts;
}): string[] => {
  const urls = [...Object.values(state.nodes).map(({ thread }) => thread?.url), ...handoffs.map(({ thread_url }) => thread_url)];
  return [...urls.flatMap((url) => (url ? (threadIdOf(url) ?? []) : [])), ...[...git.records.values()].flatMap((found) => [...found])];
};

function issueNumber(nodeId: string): number | null {
  const key = issueKey(nodeId);
  return key !== null && /^\d{1,9}$/.test(key) ? Number(key) : null;
}

/** What only GitHub can know: whether the open pull requests were merged, and the issues without one closed. */
function questionsFor(states: readonly EpicState[]): Map<string, RepoQuestion> {
  const questions = new Map<string, RepoQuestion>();
  const of = (repo: string): RepoQuestion => {
    const question = questions.get(repo) ?? { prs: new Set(), issues: new Set() };
    questions.set(repo, question);
    return question;
  };
  for (const { epic, nodes } of states) {
    of(epic.repo).issues.add(epic.issue);
    for (const [id, node] of Object.entries(nodes)) {
      if (isDone(node)) continue;
      const pr = node.pr && parsePrUrl(node.pr.url);
      const number = issueNumber(id);
      if (pr) {
        if (node.pr?.state === "open") of(pr.repo).prs.add(pr.number);
      } else if (number !== null) of(node.repo ?? epic.repo).issues.add(number);
    }
  }
  return questions;
}

/** The latest that any thread knows about each pull request. */
async function prsOf({ threads }: T3Reading): Promise<Map<string, SeenPr>> {
  const seen = new Map<string, SeenPr>();
  await inTurns(threads, ({ prs }) => {
    for (const pr of prs) {
      const state = toPrState(pr.state);
      if (!state || !pr.syncedAt) continue;
      const key = prKey(pr);
      const before = seen.get(key);
      const found: SeenPr = { state, checks: toChecks(pr.checks), mergedAt: pr.mergedAt, syncedAt: pr.syncedAt };
      seen.set(key, (before && latestPr([before, found])) ?? found);
    }
  });
  return seen;
}

/** The state with what was observed in the place of what its events say. */
function withStatus(state: EpicState, seen: ReadonlyMap<string, SeenNode>): EpicState {
  const nodes = Object.entries(state.nodes).map(([id, node]): [string, EpicNode] => {
    const truth = seen.get(id)?.truth;
    if (!truth) return [id, node];
    const { status, thread } = truth;
    // The word of the events about the thread is often old, and it would count as an agent at work.
    const shown = thread && node.thread ? { ...node.thread, status: thread.state } : node.thread;
    return status === node.status && shown === node.thread ? [id, node] : [id, { ...node, status, ...(shown && { thread: shown }) }];
  });
  return { ...state, nodes: Object.fromEntries(nodes) };
}
