import type { EpicDetail, EpicState, GpuClaim, WorldLease } from "../../src/shared/contracts.ts";
import { type AgentSession, MATCH_TYPES } from "../../src/shared/sessions.ts";
import type { NodeThread } from "../../src/shared/truth.ts";
import type { NudgeRequest, WaitCounts, WaitMessage, WaitTarget } from "../../src/shared/waits.ts";
import type { WaitConfig } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import { type GateWait, worldWaits } from "../gate-waits.ts";
import type { CpuJobFile } from "../../src/shared/schemas.ts";
import { withOrigin } from "../../src/shared/origin.ts";
import type { SessionActivity } from "../sessions/adapter.ts";
import type { SessionService } from "../sessions/service.ts";
import { canWait, type DerivedWait, deriveWaits, isOpenEpic, type NodeReading, waitKey } from "./derive.ts";
import { gpuWaits } from "./gpu.ts";
import { type EpicLog, syncLog } from "./log.ts";
import { canMessage, messageText } from "./message.ts";

/** Whether a session can take a message changes rarely, and the answer needs a look at the processes. */
const TARGETS_TTL_MS = 5 * 60 * 1000;
/** A timer that is this late means that the host was suspended, and its agents with it. */
const SUSPENDED_MS = 2 * 60 * 1000;
/**
 * After a start, a node counts as read from its first complete reading on. Some can never be complete, for
 * example with a database of another version of a provider. So after this many tries, which are five
 * minutes by default, what there is has to do: a level that can be wrong is better than one that stays
 * silent for good.
 */
const MAX_FIRST_READINGS = 10;
/** The tools with which an agent asks the user, as the start of a `tool` entry. */
const QUESTION = /^(?:AskUserQuestion|ExitPlanMode|request_user_input|question)(?::|$)/;

const OVER = "This wait is over";
const SENT = "A message was already sent for this wait";
const NO_TARGET = "This session cannot take the message";

type Sessions = Pick<
  SessionService,
  "activity" | "lastEntry" | "strongMatches" | "hasRoom" | "send"
>;

export interface WaitTrackerOptions {
  readonly db: KaibaDb;
  readonly sessions: Sessions;
  /** Puts the observed status of each node in the place of that of the event log. */
  readonly observe?: (state: EpicState) => EpicState;
  /** The threads of the nodes, from the same stored state. */
  readonly readThreads?: (state: EpicState) => ReadonlyMap<string, NodeThread>;
  readonly readLeases: (nowIso: string) => Promise<readonly WorldLease[]>;
  readonly readClaims: () => Promise<readonly GpuClaim[]>;
  readonly readWaits: () => Promise<readonly GateWait[]>;
  /** The jobs of the CPU queue. */
  readonly readJobs?: () => Promise<readonly CpuJobFile[]>;
  /** Called when the waits or the messages of an epic have changed. */
  readonly publish: (epicId: string) => void;
  readonly settings: WaitConfig;
  /** Whether the autopilot looks after stuck agents. Nothing is sent by itself then. */
  readonly hasAutopilot?: () => boolean;
  /** When the autopilot last sent a message about a node, in milliseconds, or null. */
  readonly autopilotSentAt?: (epicId: string, node: string) => number | null;
  readonly now?: () => number;
}

export type NudgeResult = { readonly message: WaitMessage } | { readonly refusal: string };

/** Who can take a message about one wait. */
interface Targets {
  readonly waitId: string;
  /** The sessions and their last changes at that time. */
  readonly key: string;
  readonly at: number;
  readonly offered: readonly WaitTarget[];
  /** False when something could not be read, so there can be more sessions. */
  readonly isComplete: boolean;
  /** The only session with the best kind of match, if it takes a message and every session is known. */
  readonly sole: WaitTarget | null;
}

interface NodeMemory {
  reading: NodeReading;
  /** Whether every provider and the last entry could be read. Without it, nothing is sent by itself. */
  isComplete: boolean;
  /** How often it was read until `reading.isRead`. */
  tries: number;
  /** The version of the session whose last entry is in `reading`. */
  looked: string | null;
  targets: Targets | null;
}

interface EpicMemory {
  log: EpicLog | null;
  readonly floors: Map<string, number>;
  readonly nodes: Map<string, NodeMemory>;
  /** Whether every node that can wait has counted as read. A node that comes later is new. */
  isReady: boolean;
}

/**
 * Knows which agents wait, and sends at most one message for each wait. It derives the waits from the
 * events and its last reading of the host each time somebody asks.
 */
export class WaitTracker {
  readonly #options: WaitTrackerOptions;
  readonly #now: () => number;
  readonly #epics = new Map<string, EpicMemory>();
  /** What was last published for each epic. */
  readonly #published = new Map<string, string>();
  readonly #problems = new Set<string>();
  #leases: readonly WorldLease[] = [];
  #claims: readonly GpuClaim[] = [];
  #waits: readonly GateWait[] = [];
  #jobs: readonly CpuJobFile[] = [];
  /** Whether the leases, the claims and the waits at the gate could be read once. */
  #areHoldersRead = false;
  #running: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #stopped = false;
  #started = false;
  /** Waits that became stuck before get no automatic message. */
  #watchingSince: number;
  #readAt: number;

  constructor(options: WaitTrackerOptions) {
    this.#options = options;
    this.#now = options.now ?? Date.now;
    this.#watchingSince = this.#now();
    this.#readAt = this.#watchingSince;
    options.db.failOpenWaitMessages("Kaiba restarted");
  }

  /** Reads the host now, and then again and again until `stop`. */
  start(): void {
    if (this.#started || this.#stopped) return;
    this.#started = true;
    const loop = () => {
      this.#timer = null;
      void this.refresh().finally(() => {
        if (!this.#stopped) this.#timer = setTimeout(loop, this.#options.settings.pollMs);
      });
    };
    loop();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** One reading of the host. Callers during a reading get that one. */
  refresh(): Promise<void> {
    if (this.#stopped) return this.#running ?? Promise.resolve();
    this.#running ??= this.#readHost()
      .catch((error) => console.error("kaiba: reading the waits failed:", error))
      .finally(() => {
        this.#readAt = this.#now();
        this.#running = null;
      });
    return this.#running;
  }

  /** A reading that begins after the call. */
  async refreshNow(): Promise<void> {
    while (this.#running) await this.#running;
    await this.refresh();
  }

  /** The waits of an epic, the latest message to each of its nodes, and whether the waits are all known. */
  view(state: EpicState): Pick<EpicDetail, "waits" | "wait_messages" | "waits_ready"> {
    const messages = this.#options.db.waitMessages(state.epic_id);
    const latest = new Map(messages.map((message) => [message.node, message]));
    const nodes = this.#epics.get(state.epic_id)?.nodes;
    return {
      waits: this.#derive(state).map(({ isWait: _, ...wait }) => {
        const targets = nodes?.get(wait.node)?.targets;
        const isOffered = targets?.waitId === wait.id && refusalOf(wait, messages) === null;
        return {
          ...wait,
          offer: isOffered
            ? { text: messageText(state.epic_id, wait), targets: [...targets.offered] }
            : null,
        };
      }),
      wait_messages: [...latest.values()],
      waits_ready: this.#isReady(state),
    };
  }

  #isReady(state: EpicState): boolean {
    const memory = this.#epics.get(state.epic_id);
    if (!isOpenEpic(state) || memory?.isReady) return true;
    return this.#candidatesOf(state).every((id) => memory?.nodes.get(id)?.reading.isRead);
  }

  counts(state: EpicState): WaitCounts {
    const raised = this.#derive(state).filter(({ level }) => level !== "waiting");
    const stuck = raised.filter(({ level }) => level === "stuck").length;
    return {
      warning: raised.length - stuck,
      stuck,
      // Times in this form sort as text.
      quiet_since: raised.map(({ last_activity_at }) => last_activity_at).sort()[0] ?? null,
    };
  }

  /** Publishes the waits of an epic if they have changed. */
  check(epicId: string): void {
    try {
      const state = this.#state(epicId);
      if (!state) return;
      const { waits, wait_messages, waits_ready } = this.view(state);
      const keyOf = (shown: unknown[], isReady: boolean) => JSON.stringify([shown, wait_messages, isReady]);
      const shown = keyOf(waits.map(({ last_activity_at: _, ...wait }) => wait), waits_ready);
      const wasReady = !isOpenEpic(state) || this.#candidatesOf(state).length === 0;
      const before = this.#published.get(epicId) ?? keyOf([], wasReady);
      this.#published.set(epicId, shown);
      if (!isOpenEpic(state)) this.#epics.delete(epicId);
      if (shown !== before) this.#options.publish(epicId);
    } catch (error) {
      console.error(`kaiba: checking the waits of ${epicId} failed:`, error);
    }
  }

  /** Sends the message that the user has seen in the offer. Null without such a node. */
  async nudge(epicId: string, nodeId: string, { waitId, sessionId }: NudgeRequest): Promise<NudgeResult | null> {
    const state = this.#state(epicId);
    if (!state || !Object.hasOwn(state.nodes, nodeId)) return null;
    const refusal = this.#refusal(state, nodeId, waitId);
    if (refusal) return { refusal };
    const targets = await this.#readFresh(epicId, nodeId, waitId);
    const target = targets?.offered.find((offered) => offered.sessionId === sessionId);
    if (!target) return { refusal: NO_TARGET };
    return this.#send(epicId, nodeId, waitId, target, false);
  }

  async #readHost(): Promise<void> {
    const { db, settings } = this.#options;
    const now = this.#now();
    if (now - this.#readAt > settings.pollMs + SUSPENDED_MS) this.#watchingSince = now;

    const open = db.openEpicIds();
    const waiting = open.flatMap((epicId) => {
      const state = this.#state(epicId);
      const ids = state ? this.#candidatesOf(state) : [];
      return ids.length > 0 ? [{ epicId, ids }] : [];
    });
    if (waiting.length > 0) await this.#readHolders();
    for (const { epicId, ids } of waiting) {
      for (const id of ids) {
        if (this.#stopped) return;
        await this.#readNode(epicId, id);
      }
      const memory = this.#memory(epicId);
      memory.isReady ||= ids.every((id) => memory.nodes.get(id)?.reading.isRead ?? true);
      await this.#readStuck(epicId).then(
        () => this.#report(`the stuck agents of ${epicId}`, null),
        (error) => this.#report(`the stuck agents of ${epicId}`, error),
      );
      if (this.#stopped) return;
      this.check(epicId);
    }
    for (const epicId of this.#epics.keys()) if (!open.includes(epicId)) this.check(epicId);
  }

  /** Logs a problem once until it is gone, as the next reading comes soon. */
  #report(what: string, problem: unknown): void {
    if (problem === null) this.#problems.delete(what);
    else if (!this.#problems.has(what)) {
      this.#problems.add(what);
      console.error(`kaiba: cannot read ${what}:`, problem);
    }
  }

  async #readHolders(): Promise<void> {
    const { readLeases, readClaims, readWaits, readJobs } = this.#options;
    const [leases, claims, waits, jobs] = await Promise.allSettled([
      readLeases(new Date(this.#now()).toISOString()),
      readClaims(),
      readWaits(),
      readJobs?.() ?? [],
    ]);
    if (leases.status === "fulfilled") this.#leases = leases.value;
    if (claims.status === "fulfilled") this.#claims = claims.value;
    if (waits.status === "fulfilled") this.#waits = waits.value;
    if (jobs.status === "fulfilled") this.#jobs = jobs.value;
    if ([leases, claims, waits].every(({ status }) => status === "fulfilled")) this.#areHoldersRead = true;
  }

  /** Reads what the sessions of a node did. What cannot be read stays as it was. */
  async #readNode(epicId: string, nodeId: string): Promise<void> {
    const { nodes } = this.#memory(epicId);
    const before = nodes.get(nodeId);
    const tries = (before?.tries ?? 0) + 1;
    const isRead = before?.reading.isRead || tries >= MAX_FIRST_READINGS;
    try {
      const { sessions: source } = this.#options;
      const found = await source.activity(epicId, nodeId);
      if (!found) {
        nodes.delete(nodeId);
        return;
      }
      const kept = before?.reading.sessions.filter(({ provider }) => found.failed.includes(provider)) ?? [];
      const sessions = mergeSessions(found.sessions, kept);
      const memory: NodeMemory = {
        reading: { isRead, sessions, question: before?.reading.question ?? null },
        isComplete: found.failed.length === 0,
        tries,
        looked: before?.looked ?? null,
        targets: before?.targets ?? null,
      };
      const entryOf = `the last entry of ${nodeId} in ${epicId}`;
      await this.#readQuestion(memory).then(
        () => this.#report(entryOf, null),
        (error) => {
          // The last question stays, and the next reading tries again.
          memory.isComplete = false;
          this.#report(entryOf, error);
        },
      );
      if (memory.isComplete && this.#areHoldersRead) memory.reading = { ...memory.reading, isRead: true };
      nodes.set(nodeId, memory);
      this.#report("the sessions of some providers", found.failed.join(", ") || null);
    } catch (error) {
      this.#report(`the sessions of ${nodeId} in ${epicId}`, error);
      const reading = { sessions: [], question: null, ...before?.reading, isRead };
      const { looked, targets } = before ?? { looked: null, targets: null };
      nodes.set(nodeId, { reading, isComplete: false, tries, looked, targets });
    }
  }

  /** Whether the session of the node ends with a question to the user. */
  async #readQuestion(memory: NodeMemory): Promise<void> {
    const { sessions, question } = memory.reading;
    const session = latestOfBest(ownOf(sessions));
    // Of any session that can be the one of the node. A message to it would pass for the answer.
    const open = ownOf(sessions).flatMap((own) => own.question ?? [])[0];
    if (open) {
      memory.reading = { ...memory.reading, question: { ...open, isOpen: true } };
      memory.looked = null;
      return;
    }
    if (question?.isOpen) memory.reading = { ...memory.reading, question: null };
    const version = session && `${session.id} ${session.updatedMs}`;
    if (version === memory.looked) return;
    const entry = session && (await this.#options.sessions.lastEntry(session.id));
    const isQuestion = entry?.role === "tool" && QUESTION.test(entry.text);
    const ms = isQuestion && entry.ts ? Date.parse(entry.ts) : Number.NaN;
    const ts = new Date(Number.isNaN(ms) ? (session?.updatedMs ?? 0) : ms).toISOString();
    memory.reading = { ...memory.reading, question: isQuestion ? { id: entry.id, ts } : null };
    memory.looked = version;
  }

  /** Finds out who can take a message about each stuck wait, and sends the automatic ones. */
  async #readStuck(epicId: string): Promise<void> {
    const state = this.#state(epicId);
    if (!state) return;
    const messages = this.#options.db.waitMessages(epicId);
    for (const wait of this.#derive(state)) {
      if (this.#stopped) return;
      if (refusalOf(wait, messages) !== null) continue;
      const targets = await this.#readTargets(epicId, wait.node, wait.id, TARGETS_TTL_MS);
      if (targets?.sole && this.#canAutomate(state, wait)) await this.#automate(epicId, wait);
    }
  }

  /** Null when the sessions cannot be read. */
  async #readTargets(epicId: string, nodeId: string, waitId: string, maxAgeMs: number): Promise<Targets | null> {
    const memory = this.#epics.get(epicId)?.nodes.get(nodeId);
    const key = JSON.stringify(ownOf(memory?.reading.sessions ?? []));
    const known = memory?.targets;
    const now = this.#now();
    if (known?.waitId === waitId && known.key === key && now - known.at < maxAgeMs) return known;
    try {
      const found = await this.#options.sessions.strongMatches(epicId, nodeId);
      const { sessions, isComplete } = found ?? { sessions: [], isComplete: true };
      const offered = sessions.filter(({ sendMode }) => sendMode !== "unsupported");
      const [best, ...others] = sessions.filter(({ matchType }) => matchType === sessions[0]?.matchType);
      // One that takes no message can still be the right one, so it counts, too.
      const isSole = isComplete && others.length === 0;
      const sole = best && isSole && offered.includes(best) ? toTarget(best) : null;
      const targets: Targets = { waitId, key, at: now, offered: offered.map(toTarget), isComplete, sole };
      // A reading can have replaced the memory meanwhile.
      const current = this.#epics.get(epicId)?.nodes.get(nodeId);
      if (current) current.targets = targets;
      this.#report(`who can take a message for ${nodeId} in ${epicId}`, null);
      return targets;
    } catch (error) {
      this.#report(`who can take a message for ${nodeId} in ${epicId}`, error);
      return null;
    }
  }

  /** In this order, because the look at the targets also finds the latest change of each session. */
  async #readFresh(epicId: string, nodeId: string, waitId: string): Promise<Targets | null> {
    const targets = await this.#readTargets(epicId, nodeId, waitId, 0);
    await this.#readNode(epicId, nodeId);
    return targets;
  }

  async #automate(epicId: string, { node, id }: DerivedWait): Promise<void> {
    const targets = await this.#readFresh(epicId, node, id);
    const state = this.#state(epicId);
    const wait = state && this.#derive(state).find((current) => current.node === node && current.id === id);
    // Everything can be different after the reading.
    if (this.#stopped || !targets?.sole || !wait || !this.#canAutomate(state, wait)) return;
    this.#send(epicId, node, id, targets.sole, true);
  }

  get #isAutomatic(): boolean {
    return this.#options.settings.autoMessage && !this.#options.hasAutopilot?.();
  }

  /** The only way to a message that no user asked for. */
  #canAutomate(state: EpicState, wait: DerivedWait): boolean {
    const { db, settings } = this.#options;
    const { stuckMs } = settings;
    if (!this.#isAutomatic || state.epic.status !== "active") return false;
    if (Date.parse(wait.last_activity_at) + stuckMs <= this.#watchingSince) return false;
    const node = this.#epics.get(state.epic_id)?.nodes.get(wait.node);
    if (!node?.isComplete) return false;
    const quietSince = this.#now() - stuckMs;
    // One that was turned off a moment ago can have asked the same agent.
    if ((this.#options.autopilotSentAt?.(state.epic_id, wait.node) ?? Number.NEGATIVE_INFINITY) > quietSince) return false;
    return !db
      .waitMessages(state.epic_id)
      .some((message) => message.node === wait.node && Date.parse(message.sent_at) > quietSince);
  }

  /** Has no `await`, so the wait that is checked is the one that is claimed. */
  #send(epicId: string, nodeId: string, waitId: string, target: WaitTarget, automatic: boolean): NudgeResult {
    const { db, sessions, settings } = this.#options;
    const state = this.#state(epicId);
    const refusal = state ? this.#refusal(state, nodeId, waitId) : OVER;
    if (refusal) return { refusal };
    if (!sessions.hasRoom(target.sessionId)) return { refusal: "This session takes no more messages now" };
    const textNow = (): string | null => {
      const current = this.#state(epicId);
      const wait = current && this.#wait(current, nodeId, waitId);
      if (!wait || wait.level !== "stuck" || (automatic && !(this.#isAutomatic && current.epic.status === "active"))) return null;
      return messageText(epicId, wait);
    };
    const text = textNow();
    if (text === null) return { refusal: OVER };

    const now = this.#now();
    const message: WaitMessage = {
      wait_id: waitId,
      node: nodeId,
      session_id: target.sessionId,
      provider: target.provider,
      text,
      sent_at: new Date(now).toISOString(),
      automatic,
      status: "queued",
      error: null,
    };
    const quietSince = automatic ? new Date(now - settings.stuckMs).toISOString() : undefined;
    if (!db.claimWaitMessage(epicId, message, quietSince)) return { refusal: SENT };
    const setStatus = (status: WaitMessage["status"], error: string | null) => {
      try {
        db.setWaitMessageStatus(epicId, message, status, error);
      } catch (cause) {
        // The message is claimed, so the worst is a status that is too old.
        console.error("kaiba: storing the status of a message failed:", cause);
      }
      this.check(epicId);
    };
    let unreadAt = Number.NEGATIVE_INFINITY;
    // Kaiba wrote it, also when the user sends it.
    const delivery = sessions.send(target.sessionId, withOrigin("automatic", text), {
      refresh: async () => {
        // The queue asks far more often than a host in trouble should be read.
        if (this.#now() - unreadAt < settings.pollMs) return false;
        const targets = await this.#readFresh(epicId, nodeId, waitId);
        // A user has decided for this session. Without one, all has to be certain.
        const node = this.#epics.get(epicId)?.nodes.get(nodeId);
        const isKnown = !automatic || Boolean(targets?.isComplete && node?.isComplete);
        if (!isKnown) unreadAt = this.#now();
        return isKnown;
      },
      isWanted: () => textNow() === text,
      onChange: ({ status, error }) => setStatus(status, error),
    });
    if (!delivery) setStatus("failed", "The session took no more messages");
    else this.check(epicId);
    return { message: db.waitMessages(epicId).find(({ node, wait_id }) => node === nodeId && wait_id === waitId) ?? message };
  }

  /** Why there can be no message about this wait now, or null. */
  #refusal(state: EpicState, nodeId: string, waitId: string): string | null {
    const messages = this.#options.db.waitMessages(state.epic_id);
    const wait = this.#wait(state, nodeId, waitId);
    return wait ? refusalOf(wait, messages) : OVER;
  }

  #wait(state: EpicState, nodeId: string, waitId: string): DerivedWait | undefined {
    return this.#derive(state).find(({ node, id }) => node === nodeId && id === waitId);
  }

  #state(epicId: string): EpicState | null {
    return this.#options.db.getEpicMeta(epicId)?.state ?? null;
  }

  #memory(epicId: string): EpicMemory {
    let memory = this.#epics.get(epicId);
    if (!memory) {
      memory = { log: null, floors: new Map(), nodes: new Map(), isReady: false };
      this.#epics.set(epicId, memory);
    }
    return memory;
  }

  #observe(stored: EpicState): EpicState {
    return this.#options.observe?.(stored) ?? stored;
  }

  #candidatesOf(stored: EpicState): string[] {
    const state = this.#observe(stored);
    if (!isOpenEpic(state)) return [];
    return Object.entries(state.nodes).flatMap(([id, node]) => (canWait(node) ? [id] : []));
  }

  #derive(stored: EpicState): DerivedWait[] {
    const state = this.#observe(stored);
    if (!isOpenEpic(state)) return [];
    const { db } = this.#options;
    const memory = this.#memory(state.epic_id);
    memory.log = syncLog(memory.log, (from) => db.getEpicEventRows(state.epic_id, from));
    const now = this.#now();
    const messages = db.waitMessages(state.epic_id);
    const names = db.waitNames(state.epic_id);
    const waits = worldWaits(this.#waits, this.#leases, this.#claims, new Date(now).toISOString());
    const gpu = gpuWaits({ state, log: memory.log, claims: this.#claims, waits, now, messages, names });
    for (const [node, { id, parts }] of gpu) {
      const isKnown = (name: string) =>
        name === id || names.some((known) => known.node === node && known.name === name && known.wait_id === id);
      for (const name of parts) if (!isKnown(name)) db.nameWait(state.epic_id, node, name, id);
    }
    const found = deriveWaits({
      state,
      log: memory.log,
      gpu,
      threads: this.#options.readThreads?.(stored),
      readings: new Map([...memory.nodes].map(([id, { reading }]) => [id, reading])),
      leases: this.#leases,
      claims: this.#claims,
      waits,
      jobs: this.#jobs,
      floors: memory.floors,
      now,
      limits: this.#options.settings,
    });
    for (const { node, id, last_activity_at } of found) {
      memory.floors.set(waitKey(node, id), Date.parse(last_activity_at));
    }
    return found.filter(({ isWait }) => isWait);
  }
}

export const createWaitTracker = (options: WaitTrackerOptions): WaitTracker => new WaitTracker(options);

function refusalOf(wait: Omit<DerivedWait, "isWait">, messages: readonly WaitMessage[]): string | null {
  if (messages.some(({ node, wait_id }) => node === wait.node && wait_id === wait.id)) return SENT;
  if (!canMessage(wait.on)) return "A message cannot help with this wait";
  return wait.level === "stuck" ? null : "This agent is not stuck";
}

const toTarget = ({ id, provider, title }: AgentSession): WaitTarget => ({ sessionId: id, provider, title });

/** For a reading with gaps: each session with its latest change and its best match of both. */
function mergeSessions(
  found: readonly SessionActivity[],
  kept: readonly SessionActivity[],
): SessionActivity[] {
  const merged = new Map(kept.map((session) => [session.id, session]));
  for (const session of found) {
    const before = merged.get(session.id);
    const matchType = MATCH_TYPES.find((type) => type === before?.matchType || type === session.matchType);
    const updatedMs = Math.max(session.updatedMs, before?.updatedMs ?? 0);
    merged.set(session.id, { ...session, updatedMs, matchType: matchType ?? session.matchType });
  }
  return [...merged.values()];
}

/** The sessions of the node itself. One that mentions it can be that of another agent. */
const ownOf = (sessions: readonly SessionActivity[]) =>
  sessions.filter(({ matchType }) => matchType !== "mention");

/** The latest of the sessions with the strongest kind of match. */
function latestOfBest(sessions: readonly SessionActivity[]): SessionActivity | null {
  const [best] = [...sessions].sort(
    (a, b) =>
      MATCH_TYPES.indexOf(a.matchType) - MATCH_TYPES.indexOf(b.matchType) || b.updatedMs - a.updatedMs,
  );
  return best ?? null;
}
