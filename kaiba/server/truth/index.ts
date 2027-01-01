import type { EpicDetail, EpicNode, EpicState } from "../../src/shared/contracts.ts";
import { observedState } from "../../src/shared/epic-list.ts";
import type { EpicTruth, NodeThread, NodeTruth } from "../../src/shared/truth.ts";
import type { NodeWait } from "../../src/shared/waits.ts";
import type { Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import { inTurns, type T3Reader, type T3Reading, t3ReaderOf } from "../sessions/t3-reader.ts";
import { isOpenEpic } from "../waits/derive.ts";
import { EpicLog, isDone, syncLog } from "../waits/log.ts";
import { type AnswerStore, GitHub, type RepoQuestion, type RunGh, type SeenIssue } from "./github.ts";
import { healthOf } from "./health.ts";
import { findCoordinator, type FoundLink, type GitFacts, indexThreads, issueKey, linkThreads, readGitFacts, type ThreadIndex, threadIdOf } from "./links.ts";
import { type IssueName, latestPr, parseIssueUrl, parsePrUrl, type PrName, prKey, type SeenPr, toChecks, toPrState } from "./pr.ts";
import { type SeenThread, statusOf, toThread } from "./status.ts";

/** For so long, the state of a thread still counts when T3 Code cannot be read. A merge counts for good. */
const KEEP_MS = 10 * 60_000;
/** How often somebody looks whether it is time to ask GitHub again. */
const GITHUB_TICK_MS = 10_000;
const DAY_MS = 24 * 60 * 60_000;
/** For an epic that does not say when it started. */
const DEFAULT_AGE_MS = 30 * DAY_MS;

export interface TruthOptions {
  readonly config: Pick<Config, "sessionRoots" | "github" | "env" | "waits">;
  readonly db: Pick<KaibaDb, "openEpicIds" | "getEpicMeta" | "getEpicDetail" | "getEpicEventRows" | keyof AnswerStore>;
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
  /** The ID of the thread in T3 Code of the agent that runs the epic, or null. */
  orchestratorThread(state: EpicState): string | null;
  /** One reading of the sources. Callers during a reading get that one. */
  refresh(): Promise<void>;
  /** A reading that begins after the call and asks every source, also one that is not due. */
  refreshNow(): Promise<void>;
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
  /** When a node that is done ended. */
  readonly endedAt: string | null;
  readonly lastRunAt: string | null;
}

interface LoggedPr extends PrName {
  readonly url: string;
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
  #githubTimer: ReturnType<typeof setInterval> | null = null;
  #started = false;

  constructor(options: TruthOptions) {
    const { config, now = Date.now, runGh, reader } = options;
    const { t3code } = config.sessionRoots;
    this.#options = options;
    this.#now = now;
    this.#reader = reader ?? (t3code === null ? null : t3ReaderOf(t3code));
    this.#github = config.github ? new GitHub({ env: config.env, now, store: options.db, run: runGh }) : null;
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
    // On its own, as a reading of T3 Code can take long.
    if (this.#github) this.#githubTimer = setInterval(() => void this.#askGitHub(), GITHUB_TICK_MS);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (this.#githubTimer) clearInterval(this.#githubTimer);
    this.#reader?.close();
    await this.#running;
  }

  refresh(): Promise<void> {
    return this.#start(false);
  }

  async refreshNow(): Promise<void> {
    while (this.#running) await this.#running;
    await this.#start(true);
  }

  #start(isForced: boolean): Promise<void> {
    if (this.#stop.signal.aborted || !this.#isOn) return this.#running ?? Promise.resolve();
    this.#running ??= this.#read(isForced)
      .catch((error) => console.error("kaiba: reading the truth failed:", error))
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #askGitHub(): Promise<void> {
    try {
      const ids = this.#options.db.openEpicIds();
      const states = ids.flatMap((id) => this.#options.db.getEpicMeta(id)?.state ?? []);
      const hasAsked = await this.#github?.refresh(this.#questionsFor(states), this.#stop.signal);
      if (hasAsked && !this.#stop.signal.aborted) for (const id of ids) this.#check(id);
    } catch (error) {
      console.error("kaiba: asking GitHub failed:", error);
    }
  }

  async #read(isForced: boolean): Promise<void> {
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
    const onGitHub = this.#github?.refresh(
      this.#questionsFor(open.map(({ state }) => state)),
      this.#stop.signal,
      isForced,
    );
    if (this.#reader && open.length > 0) {
      const sinceMs = Math.min(
        ...open.map(({ state: { epic } }) =>
          epic.started_at ? Date.parse(epic.started_at) - DAY_MS : this.#now() - DEFAULT_AGE_MS,
        ),
      );
      await this.#readThreads(this.#reader, sinceMs, open.flatMap(namedThreads), isForced ? this.#now() : undefined);
    }
    for (const { id, state, handoffs, git } of open) {
      const reading = this.#threadsNow();
      const links = reading ? linkThreads(state, handoffs, git, reading) : NO_LINKS.links;
      this.#epics.set(id, {
        links,
        coordinator: reading && (recordedOrchestrator(state, reading.byId) ?? findCoordinator(links, reading.byId)),
      });
    }
    for (const id of this.#epics.keys()) if (!ids.includes(id)) this.#epics.delete(id);
    for (const id of this.#logs.keys()) if (!ids.includes(id)) this.#logs.delete(id);
    await onGitHub;
    if (this.#stop.signal.aborted) return;
    for (const { id } of open) this.#check(id);
  }

  async #readThreads(reader: T3Reader, sinceMs: number, ids: readonly string[], notBefore?: number): Promise<void> {
    try {
      const reading = await reader.read(sinceMs, ids, notBefore);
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

  orchestratorThread(state: EpicState): string | null {
    const { orchestrator_url: recorded } = state.epic;
    const ofLog = recorded ? threadIdOf(recorded) : null;
    return ofLog ?? this.#epics.get(state.epic_id)?.coordinator?.threadId ?? null;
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
    return observedState(state, this.#truthOf(state, this.#observe(state)));
  }

  view(state: EpicState): Pick<EpicDetail, "truth" | "health"> {
    const { waits, config } = this.#options;
    const seen = this.#observe(state);
    const truth = this.#truthOf(state, seen);
    const isOpen = isOpenEpic(state);
    const health = healthOf({
      state: observedState(state, truth),
      nodes: truth.nodes,
      coordinator: truth.coordinator,
      log: this.#log(state),
      waits: isOpen ? waits(state) : [],
      endedAt: (id) => seen.get(id)?.endedAt ?? null,
      lastRunAt: (id) => seen.get(id)?.lastRunAt ?? null,
      now: this.#now(),
      stuckMs: config.waits.stuckMs,
    });
    return { truth, health };
  }

  #truthOf(state: EpicState, seen: ReadonlyMap<string, SeenNode>): EpicTruth {
    const { epic } = state;
    const { coordinator } = this.#epics.get(state.epic_id) ?? NO_LINKS;
    const issue = isOpenEpic(state) ? this.#github?.issue(epic.repo, epic.issue) : null;
    return {
      epic: issue?.isClosed
        ? { status: "closed", closed_at: issue.closedAt }
        : { status: epic.status, closed_at: epic.closed_at ?? null },
      nodes: Object.fromEntries([...seen].map(([id, { truth }]) => [id, truth])),
      coordinator: (coordinator && this.#thread(coordinator)?.shown) ?? null,
      ...this.#sources(state),
    };
  }

  #sources(state: EpicState): Pick<EpicTruth, "read_at" | "unread"> {
    if (!isOpenEpic(state)) return { read_at: null, unread: [] };
    const repos = [...this.#questionsFor([state]).keys()];
    // The oldest one, as a fresh answer of one source must not hide an old one of another.
    const times = [this.#reading?.at, this.#github?.readAt(repos)].filter((at) => typeof at === "number");
    return {
      read_at: times.length > 0 ? new Date(Math.min(...times)).toISOString() : null,
      unread: [
        ...(this.#isT3Unread || (this.#reader && !this.#reading) ? ["T3 Code"] : []),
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
        const ofLog = this.#prsOf(state, id, node);
        const named = ofLog.at(-1) ?? this.#ownPr(link, node.repo ?? state.epic.repo);
        const pr = named && this.#pr(named);
        const { status, reason, endedAt } = statusOf({
          node,
          logged,
          thread,
          prs: ofLog.flatMap((each) => (this.#github?.isMissing(each) ? [] : [this.#pr(each)])),
          issue: this.#issueOf(state, id, node),
          now: this.#now(),
        });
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
                      url: named.url,
                      state: pr.state,
                      checks: pr.checks,
                      synced_at: pr.syncedAt,
                    }
                  : null,
            },
            endedAt,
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
  #ownPr(link: FoundLink | undefined, repo: string): LoggedPr | null {
    const prs = this.#reading?.byId.get(link?.threadId ?? "")?.prs.filter((pr) => pr.repo === repo) ?? [];
    return prs.length === 1 ? (prs[0] ?? null) : null;
  }

  #pr(name: PrName): SeenPr | null {
    const inThreads = this.#reading?.prs.get(prKey(name));
    const onGitHub = this.#github?.pr(name);
    return latestPr([inThreads, onGitHub].filter((pr) => pr != null));
  }

  /** Every pull request that the events name, the latest last. */
  #prsOf(state: EpicState, id: string, node: EpicNode): LoggedPr[] {
    const repo = (node.pr && parsePrUrl(node.pr.url)?.repo) ?? node.repo ?? state.epic.repo;
    return [...(this.#log(state).nodes.get(id)?.prs.values() ?? [])].flatMap(({ number, url }) => {
      if (url === null) return [{ repo, number, url: `https://github.com/${repo}/pull/${number}` }];
      const named = parsePrUrl(url);
      return named ? [{ ...named, url }] : [];
    });
  }

  #issueOf(state: EpicState, id: string, node: EpicNode): SeenIssue | null {
    const issue = issueNameOf(state, id, node);
    return (issue && this.#github?.issue(issue.repo, issue.number)) ?? null;
  }

  /**
   * What only GitHub can know: what became of each pull request, also of one that the log has as over, and of
   * the issue of each node that is not done. No issue that is open again makes a node undone.
   */
  #questionsFor(states: readonly EpicState[]): Map<string, RepoQuestion> {
    const questions = new Map<string, RepoQuestion>();
    const of = (repo: string): RepoQuestion => {
      const question = questions.get(repo) ?? { prs: new Set(), issues: new Set() };
      questions.set(repo, question);
      return question;
    };
    for (const state of states) {
      of(state.epic.repo).issues.add(state.epic.issue);
      for (const [id, node] of Object.entries(state.nodes)) {
        for (const { repo, number } of this.#prsOf(state, id, node)) of(repo).prs.add(number);
        const issue = isDone(node) ? null : issueNameOf(state, id, node);
        if (issue) of(issue.repo).issues.add(issue.number);
      }
    }
    return questions;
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
  const urls = [
    state.epic.orchestrator_url,
    ...Object.values(state.nodes).map(({ thread }) => thread?.url),
    ...handoffs.map(({ thread_url }) => thread_url),
  ];
  return [...urls.flatMap((url) => (url ? (threadIdOf(url) ?? []) : [])), ...[...git.records.values()].flatMap((found) => [...found])];
};

function recordedOrchestrator({ epic }: EpicState, byId: T3Reading["byId"]): FoundLink | null {
  const { orchestrator_url: url } = epic;
  const threadId = url ? threadIdOf(url) : null;
  return url && threadId !== null && byId.has(threadId) ? { threadId, by: "event", url } : null;
}

/** The issue of a node, by its URL or else by its key. The one of the epic is not that of a node. */
function issueNameOf({ epic }: EpicState, id: string, node: EpicNode): IssueName | null {
  const key = issueKey(id);
  if (key === null) return null;
  const isNumber = /^\d{1,9}$/.test(key);
  const named = parseIssueUrl(node.url ?? "") ?? (isNumber ? { repo: node.repo ?? epic.repo, number: Number(key) } : null);
  return named && !(named.repo === epic.repo && named.number === epic.issue) ? named : null;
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
