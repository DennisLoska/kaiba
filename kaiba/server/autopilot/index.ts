import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import type { Router } from "@pelen/kit/ai";
import type {
  AutopilotAction,
  AutopilotFallback,
  AutopilotKind,
  AutopilotSettings,
  AutopilotView,
} from "../../src/shared/autopilot.ts";
import type { EpicState } from "../../src/shared/contracts.ts";
import type { Blocker } from "../../src/shared/health.ts";
import type { EpicTruth, NodeThread } from "../../src/shared/truth.ts";
import { withOrigin } from "../../src/shared/origin.ts";
import { createAiRouter } from "../ai/index.ts";
import type { Config } from "../config.ts";
import type { KaibaDb } from "../db.ts";
import { SendError } from "../sessions/adapter.ts";
import { type RunCli, runCli } from "../sessions/processes.ts";
import { redactSecrets } from "../sessions/redact.ts";
import type { SessionService } from "../sessions/service.ts";
import type { Truth } from "../truth/index.ts";
import { MAX_SUMMARY_CHARS } from "../truth/health.ts";
import { threadIdOf } from "../truth/links.ts";
import { MAX_OPTIONS } from "../truth/status.ts";
import { nodeRef } from "../waits/derive.ts";
import type { WaitTracker } from "../waits/tracker.ts";
import { type Ask, createDecide, type Decide } from "./decide.ts";
import { createSessionHost, createT3Host, type Expected, type HostAdapter, isThreadId, stateKey } from "./hosts.ts";
import {
  alertText,
  answerText,
  coordinatorText,
  type Facts,
  goOnText,
  progressText,
  proposalText,
  resumeText,
  switchText,
  whyOf,
} from "./messages.ts";
import { type Act, planStep } from "./plan.ts";
import { createMemory } from "./settings.ts";
import { ActionStore, MAX_FAILURES } from "./store.ts";

const MINUTE = 60_000;
const TICK_MS = MINUTE;
/** Between two steps for the same blocker, and after a message about a wait of the same node. */
const BETWEEN_MS = 15 * MINUTE;
/** After a try that ended before anything was sent. */
const RETRY_MS = 5 * MINUTE;
/** A tick that is this late means that the host was suspended, and its agents with it. */
const SUSPENDED_MS = 2 * MINUTE;
const SEND_TIMEOUT_MS = 2 * MINUTE;
/** How often a message on its way looks whether it is still allowed. */
const ALLOWED_MS = 1_000;
/** An agent that worked for so long after a message has made progress, so the next standstill is a new one. */
const PROGRESS_MS = 2 * 60 * MINUTE;
const MAX_REASON_CHARS = 1_000;

export interface AutopilotOptions {
  readonly config: Pick<Config, "ai" | "dbPath" | "env" | "sessionRoots">;
  readonly db: KaibaDb;
  readonly sessions: SessionService;
  readonly truth: Truth;
  /** Read again before each action, as they say who is quiet. */
  readonly waits?: Pick<WaitTracker, "refresh">;
  /** Called when something was done for an epic. */
  readonly publish?: (epicId: string) => void;
  readonly now?: () => number;
  /** Tests replace these, so they reach no agent, no model and no clock. */
  readonly run?: RunCli;
  readonly router?: Router;
  readonly hosts?: { readonly t3: HostAdapter | null; readonly session: (provider: HostAdapter["id"]) => HostAdapter };
  readonly tickMs?: number;
}

export interface Autopilot {
  view(): AutopilotView;
  /** Changes the settings that `parseChange` has checked, and answers with what is true from then on. */
  setSettings(change: Partial<AutopilotSettings>): AutopilotView;
  /**
   * Whether it looks after the blockers, so that nobody else sends a message by itself. Also when it has
   * stopped itself, as an agent could have got one of its messages already.
   */
  isInCharge(): boolean;
  /** When it last sent a message about a node, in milliseconds, or null. */
  messagedAt(epicId: string, node: string): number | null;
  /** One look at all blockers, with what follows from it. Callers during a look get that one. */
  tick(): Promise<void>;
  start(): void;
  stop(): Promise<void>;
}

/** Somebody who can get a message. Kaiba finds it by the links of the epic, and never by a text. */
interface Agent {
  readonly host: HostAdapter;
  readonly id: string;
  /** For the log. */
  readonly target: string;
  readonly thread: NodeThread | null;
}

/** A blocker that still stands, with all that is known about it now. */
interface Case {
  readonly epicId: string;
  readonly state: EpicState;
  readonly blocker: Blocker;
  readonly truth: EpicTruth;
  /** That of the agent that stands still. */
  readonly thread: NodeThread | null;
}

/** All of one action, before it is stored. */
interface Draft {
  readonly kind: AutopilotKind;
  readonly agent: Agent | null;
  readonly text: string;
  readonly why: string;
  /** With a change of the model: the one before and the one after it. */
  readonly models?: readonly AutopilotFallback[];
  readonly send: (agent: Agent, text: string, signal: AbortSignal) => Promise<void>;
}

/** What an agent without quota goes on with. */
interface ModelChange {
  readonly to: AutopilotFallback;
  readonly models: readonly AutopilotFallback[];
}

class LiveAutopilot implements Autopilot {
  readonly #options: AutopilotOptions;
  readonly #now: () => number;
  readonly #store: ActionStore;
  readonly #memory: ReturnType<typeof createMemory>;
  readonly #t3: HostAdapter | null;
  readonly #session: (provider: HostAdapter["id"]) => HostAdapter;
  readonly #decide: Decide;
  readonly #stop = new AbortController();
  /** When a blocker that could not be handled is looked at again, by epic and ID. */
  readonly #later = new Map<string, number>();
  /** Ends the message that is on its way when it is no longer allowed. */
  #checkSending: () => void = () => {};
  #running: Promise<void> | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  #isStarted = false;
  #tickedAt: number | null = null;
  #restUntil = 0;

  constructor(options: AutopilotOptions) {
    const { config, db, sessions, now = Date.now, run = runCli } = options;
    const { dbPath, env, sessionRoots } = config;
    this.#options = options;
    this.#now = now;
    this.#store = new ActionStore(db, now);
    this.#store.failOpen("Kaiba restarted, so nobody knows whether it arrived");
    this.#memory = createMemory(dbPath === ":memory:" ? null : join(dirname(dbPath), "autopilot.json"));
    this.#t3 = options.hosts
      ? options.hosts.t3
      : sessionRoots.t3code === null
        ? null
        : createT3Host({ userdataDir: sessionRoots.t3code, env, run, now });
    this.#session = options.hosts?.session ?? ((provider) => createSessionHost(provider, sessions));
    let router = options.router;
    this.#decide = createDecide(() => (router ??= createAiRouter(config.ai)), dbPath);
  }

  get #settings(): AutopilotSettings {
    return this.#memory.get().settings;
  }

  view(): AutopilotView {
    const { settings, paused_reason } = this.#memory.get();
    return { settings, paused_reason, actions: this.#store.list() };
  }

  setSettings(change: Partial<AutopilotSettings>): AutopilotView {
    const before = this.#memory.get();
    const settings = { ...before.settings, ...change };
    const isTurnedOn = settings.enabled && !before.settings.enabled;
    this.#memory.set({
      settings,
      paused_reason: settings.enabled ? null : before.paused_reason,
      resumed_after: isTurnedOn ? this.#store.last() : before.resumed_after,
    });
    if (isTurnedOn) {
      this.#later.clear();
      this.#tickedAt = null;
    }
    this.#checkSending();
    this.#schedule(0);
    return this.view();
  }

  isInCharge(): boolean {
    const { settings, paused_reason } = this.#memory.get();
    return settings.enabled || paused_reason !== null;
  }

  messagedAt(epicId: string, node: string): number | null {
    return this.#store.messagedAt(epicId, node);
  }

  start(): void {
    if (this.#isStarted || this.#stop.signal.aborted) return;
    this.#isStarted = true;
    this.#schedule(0);
  }

  async stop(): Promise<void> {
    this.#stop.abort();
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    await this.#running;
  }

  /** While it is off, a look only reads the settings, as another server can turn it on. */
  #schedule(ms: number): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.#isStarted || this.#stop.signal.aborted) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      void this.tick().finally(() => this.#schedule(this.#options.tickMs ?? TICK_MS));
    }, ms);
  }

  tick(): Promise<void> {
    this.#running ??= this.#look()
      .catch((error) => {
        if (!this.#stop.signal.aborted) console.error("kaiba: the autopilot failed:", error);
      })
      .finally(() => {
        this.#running = null;
      });
    return this.#running;
  }

  async #look(): Promise<void> {
    if (!this.#isOn) {
      this.#tickedAt = null;
      return;
    }
    const now = this.#now();
    const isLate = this.#tickedAt !== null && now - this.#tickedAt > (this.#options.tickMs ?? TICK_MS) + SUSPENDED_MS;
    // Agents that slept as well look quiet, and they go on by themselves.
    if (isLate) this.#restUntil = now + BETWEEN_MS;
    try {
      if (now < this.#restUntil) return;
      this.#store.forget();
      for (const [key, until] of this.#later) if (until <= now) this.#later.delete(key);
      const due = this.#options.db
        .openEpicIds()
        .flatMap((epicId) => this.#standing(epicId).map(({ blocker }) => ({ epicId, blocker })))
        .filter(({ epicId, blocker }) => this.#isDue(epicId, blocker))
        .sort((a, b) => Date.parse(a.blocker.since) - Date.parse(b.blocker.since));
      for (const { epicId, blocker } of due) {
        if (!this.#isOn) return;
        const until = await this.#handle(epicId, blocker.id).catch((error) => {
          if (!this.#stop.signal.aborted) console.error(`kaiba: the autopilot could not handle ${blocker.id}:`, error);
          return this.#now() + RETRY_MS;
        });
        if (until !== null) this.#later.set(keyOf(epicId, blocker.id), until);
      }
    } finally {
      // After the work, which can take longer than a tick.
      this.#tickedAt = this.#now();
    }
  }

  get #isOn(): boolean {
    return this.#settings.enabled && !this.#stop.signal.aborted;
  }

  /** Whether a real message about an epic may go out. */
  #isAllowed(epicId: string): boolean {
    const { dry_run, paused_epics } = this.#settings;
    return this.#isOn && !dry_run && !paused_epics.includes(epicId);
  }

  /** The blockers of an epic that are old enough, from what was read last. */
  #standing(epicId: string): Case[] {
    const { db, truth: source } = this.#options;
    const { paused_epics, limit_minutes } = this.#settings;
    const state = db.getEpicMeta(epicId)?.state;
    if (!state || paused_epics.includes(epicId) || state.epic.provenance !== "live") return [];
    if (state.epic.status !== "active" && state.epic.status !== "blocked") return [];
    const { truth, health } = source.view(state);
    if (health.state === "done") return [];
    return health.blockers
      .filter(({ since }) => this.#now() - Date.parse(since) >= limit_minutes * MINUTE)
      .map((blocker) => {
        const thread = blocker.node === null ? truth.coordinator : (truth.nodes[blocker.node]?.thread ?? null);
        return { epicId, state, blocker, truth, thread };
      });
  }

  #find(epicId: string, blockerId: string): Case | null {
    return this.#standing(epicId).find(({ blocker }) => blocker.id === blockerId) ?? null;
  }

  #isDue(epicId: string, blocker: Blocker): boolean {
    const now = this.#now();
    if (now < (this.#later.get(keyOf(epicId, blocker.id)) ?? 0)) return false;
    const { steps, lastAt } = this.#taken(epicId, blocker);
    return !steps.has(3) && (lastAt === null || now - lastAt >= BETWEEN_MS);
  }

  /** What was done about a blocker, also by a message about the same wait from elsewhere. */
  #taken(epicId: string, blocker: Blocker): { steps: Set<number>; lastAt: number | null } {
    const isDry = this.#settings.dry_run;
    const { steps } = this.#store.taken(epicId, blocker.id, isDry);
    const last = this.#store.lastOf(epicId, blocker.node, isDry);
    const sent = this.#options.db
      .waitMessages(epicId)
      .filter(({ node, status }) => node === blocker.node && status !== "failed" && status !== "stopped");
    const isAsked = sent.some(({ node, wait_id }) => blocker.kind === "quiet" && blocker.id === `quiet:${node}:${wait_id}`);
    const times = [...sent.map(({ sent_at }) => Date.parse(sent_at)), ...(last ? [Date.parse(last.created_at)] : [])];
    return {
      steps: new Set([...steps, ...(isAsked ? [1] : [])]),
      lastAt: times.length > 0 ? Math.max(...times) : null,
    };
  }

  /**
   * What was done about the same standstill when it had another ID. A message starts a run, and when that
   * ends without progress there is a new blocker, which would start from the first step without end.
   */
  #spent(epicId: string, { id, node, kind, since, summary }: Blocker, thread: NodeThread | null): ReadonlySet<Act> {
    const last = this.#store.lastOf(epicId, node, this.#settings.dry_run);
    if (!last) return new Set();
    if (last.blocker_id === id) return last.acts;
    // Not since an alert, as a coordinator can still act on its message after that.
    const messagedAt = last.messaged_at;
    if (messagedAt === null || Date.parse(since) - Date.parse(messagedAt) >= PROGRESS_MS) return new Set();
    // What it waited for then has ended only now.
    if (kind === "released") return new Set();
    // Another question is progress.
    if (kind === "question" && !last.reason.endsWith(redactSecrets(summary))) return new Set();
    const acts = new Set(last.acts);
    // The quota was back, and it is used up again.
    if (kind === "limit" && thread?.reset_at && thread.reset_at > messagedAt) acts.delete("resume");
    return acts;
  }

  /** Takes the next step for a blocker. Gives the time before which there is nothing to do, or null. */
  async #handle(epicId: string, blockerId: string): Promise<number | null> {
    const retry = () => this.#now() + RETRY_MS;
    await this.#readAgain();
    let found = this.#find(epicId, blockerId);
    if (!found || !this.#isDue(epicId, found.blocker)) return null;
    // Without it, a coordinator or an answer could be missing.
    if (this.#t3 && found.truth.unread.includes("T3 Code")) return retry();

    const seen = this.#seen(found);
    // Nobody waits for one that gets no message, for example as its session is open in a terminal.
    const [agent, lost] = await reached(await this.#agentOf(found));
    const [coordinator, lostCoordinator] = await reached(this.#coordinatorOf(found, agent));
    const isDry = this.#settings.dry_run;
    const ask = this.#askOf(found, agent);
    const spent = this.#spent(epicId, found.blocker, found.thread);
    const change = found.blocker.kind === "limit" && agent ? await this.#fallbackOf(agent) : null;
    const plan = planStep({
      kind: found.blocker.kind,
      used: this.#taken(epicId, found.blocker).steps,
      spent,
      now: this.#now(),
      limitMs: this.#settings.limit_minutes * MINUTE,
      resetAt: found.thread?.reset_at ?? null,
      hasAgent: agent !== null,
      hasCoordinator: coordinator !== null,
      canDecide: "question" in ask,
      fallback: change?.to ?? null,
    });
    if (plan === null) return null;
    // Not much longer than usual, as a provider can change the time of a reset.
    if ("until" in plan) return Math.min(plan.until, this.#now() + BETWEEN_MS);

    // Before a model is asked for nothing. An alert has no limit.
    if (plan.act !== "alert" && this.#store.isFull(epicId, isDry)) return retry();

    let { step, act } = plan;
    const isRefused = lost === null && "refusal" in ask && ask.refusal !== "";
    const reason = lost ?? lostCoordinator;
    const refusal = isRefused ? ask.refusal : reason && `No message gets through: ${reason}.`;
    let draft = this.#draft(act, found, agent, coordinator, change, refusal);
    if (plan.act === "decide" && agent && "question" in ask) {
      const decision = await this.#decide(ask, this.#stop.signal);
      if ("refusal" in decision) {
        [step, act] = [3, "alert"];
        draft = this.#draft(act, found, agent, coordinator, change, decision.refusal);
      } else {
        draft = this.#decided(found, agent, decision.answer, decision.reason);
      }
      // A model takes its time.
      await this.#readAgain();
    }
    if (!draft) return retry();

    if (draft.agent) {
      const problem = await this.#check(draft.agent, agent);
      if (problem) return retry();
    }
    // From here to the claim nothing waits, so what is checked is what is stored.
    found = this.#find(epicId, blockerId);
    const isSame = found && this.#seen(found) === seen && this.#isDue(epicId, found.blocker);
    if (!found || !isSame || !this.#isOn || this.#settings.dry_run !== isDry) return retry();
    if (plan.act === "decide" && step === 2 && !this.#settings.decide) return retry();
    return this.#act(found, step, draft, new Set([...spent, act]), isDry);
  }

  async #act(
    { epicId, blocker }: Case,
    step: number,
    draft: Draft,
    acts: ReadonlySet<Act>,
    isDry: boolean,
  ): Promise<number | null> {
    const { kind, agent, text, why, models = [], send } = draft;
    const action: AutopilotAction = {
      id: randomUUID().replaceAll("-", ""),
      epic_id: epicId,
      node: blocker.node,
      blocker_id: blocker.id,
      step,
      kind,
      target: agent?.target ?? "user",
      text,
      reason: redactSecrets(`${why} ${blocker.summary}`).slice(0, MAX_REASON_CHARS),
      status: isDry ? "dry_run" : agent ? "claimed" : "sent",
      error: null,
      created_at: new Date(this.#now()).toISOString(),
    };
    const refusal = this.#store.claim(action, { acts, models });
    if (refusal === "full") return this.#now() + RETRY_MS;
    if (refusal === "taken") return null;
    this.#publish(epicId);
    if (!agent || isDry) return null;
    const cancel = new AbortController();
    this.#checkSending = () => {
      if (!this.#isAllowed(epicId)) cancel.abort();
    };
    // Another server can take the change of the settings.
    const watch = setInterval(this.#checkSending, ALLOWED_MS);
    try {
      const signal = AbortSignal.any([this.#stop.signal, cancel.signal, AbortSignal.timeout(SEND_TIMEOUT_MS)]);
      await Promise.race([send(agent, withOrigin("automatic", text), signal), failOn(signal)]);
      this.#store.settle(action.id, "sent", null);
    } catch (error) {
      if (!(error instanceof SendError)) console.error("kaiba: the autopilot could not send a message:", error);
      const said = error instanceof SendError ? error.message : "Sending failed";
      this.#store.settle(action.id, "failed", redactSecrets(said).slice(0, MAX_REASON_CHARS));
      this.#pauseIfFailing();
    } finally {
      clearInterval(watch);
      this.#checkSending = () => {};
    }
    this.#publish(epicId);
    return null;
  }

  #pauseIfFailing(): void {
    const memory = this.#memory.get();
    if (!memory.settings.enabled || !this.#store.isFailing(memory.resumed_after)) return;
    this.#memory.set({
      ...memory,
      settings: { ...memory.settings, enabled: false },
      paused_reason: `${MAX_FAILURES} messages in a row could not be sent. Turn it on again when the reason is gone.`,
    });
  }

  /** What has to be as before when something is sent. */
  #seen(found: Case): string {
    return JSON.stringify([found.thread && stateKey(found.thread), this.#textOf(found)]);
  }

  /** All that an agent said about why it stands still, or null when a part of it is missing. */
  #textOf({ state, blocker: { node, summary } }: Case): string | null {
    const said = redactSecrets((node !== null && this.#options.truth.statusText(state, node)) || "");
    if (said.startsWith(summary)) return said;
    return summary.length < MAX_SUMMARY_CHARS ? summary : null;
  }

  async #readAgain(): Promise<void> {
    await this.#options.truth.refresh();
    await this.#options.waits?.refresh();
  }

  #publish(epicId: string): void {
    this.#options.publish?.(epicId);
  }

  /** Reads the receiver again, and for a coordinator also the agent that it should help. */
  #check(receiver: Agent, blocked: Agent | null): Promise<string | null> {
    const expected = (agent: Agent, isHelper: boolean): Expected => ({ id: agent.id, thread: agent.thread, isHelper });
    if (receiver === blocked) return receiver.host.check([expected(receiver, false)]);
    const isSameHost = blocked !== null && blocked.host === receiver.host;
    return receiver.host.check([expected(receiver, true), ...(isSameHost ? [expected(blocked, false)] : [])]);
  }

  /** The agent that stands still, if there is no doubt who it is. */
  async #agentOf({ epicId, blocker, thread }: Case): Promise<Agent | null> {
    if (thread) return this.#t3Agent(thread);
    if (blocker.node === null) return null;
    const found = await this.#options.sessions.strongMatches(epicId, blocker.node);
    const [best, ...others] = (found?.sessions ?? []).filter(
      ({ matchType }, _, all) => matchType === all[0]?.matchType,
    );
    // One of T3 Code without a link is one of which nobody knows the question.
    if (!best || others.length > 0 || !found?.isComplete || best.provider === "t3code") return null;
    if (best.sendMode === "unsupported") return null;
    return { host: this.#session(best.provider), id: best.id, target: `${best.provider}:${best.id}`, thread: null };
  }

  #t3Agent(thread: NodeThread): Agent | null {
    const id = threadIdOf(thread.url);
    if (!this.#t3 || thread.host !== "t3code" || !isThreadId(id)) return null;
    return { host: this.#t3, id, target: thread.url, thread };
  }

  /** Only one that can help: not the one that stands still, and no one with a question or without quota. */
  #coordinatorOf({ blocker, truth: { coordinator } }: Case, blocked: Agent | null): Agent | null {
    if (!coordinator || blocker.node === null) return null;
    if (coordinator.state === "asking" || coordinator.state === "limited") return null;
    const agent = this.#t3Agent(coordinator);
    return agent && agent.id !== blocked?.id ? agent : null;
  }

  /** The first one that the user allows, and that the agent has not used up already. */
  async #fallbackOf(agent: Agent): Promise<ModelChange | null> {
    const { fallbacks, dry_run } = this.#settings;
    if (fallbacks.length === 0 || !agent.host.capabilities.has("switchModel")) return null;
    const current = await agent.host.modelOf(agent.id);
    const used = [...(current ? [current] : []), ...this.#store.modelsOf(agent.target, dry_run)];
    const to = fallbacks.find(({ provider, model }) => !used.some((one) => one.provider === provider && one.model === model));
    return to ? { to, models: current ? [current, to] : [to] } : null;
  }

  /** What a model would be asked, or why it is not. */
  #askOf(found: Case, agent: Agent | null): Ask | { readonly refusal: string } {
    const { state, blocker, thread } = found;
    const { node, kind } = blocker;
    if (kind !== "question" && kind !== "blocked" && kind !== "failed") return { refusal: "" };
    if (!this.#settings.decide) return { refusal: "No model decides this, as the settings do not allow it." };
    if (!agent) return { refusal: "Kaiba does not know for sure which session it is." };
    const shown = node === null ? null : state.nodes[node];
    const task = [shown?.type, shown?.label, thread?.title].filter((text) => typeof text === "string");
    const context = { epic: state.epic.title, node, task: shown?.label ?? null, thread: thread?.title ?? null };
    if (kind !== "question") {
      const question = this.#textOf(found);
      if (question === null) return { refusal: "No model decides this, as the text is too long." };
      return { goal: "step", question, options: [], task, context };
    }
    const questions = thread?.question?.questions ?? [];
    const [asked] = questions;
    if (!asked || !agent.host.capabilities.has("answer")) return { refusal: "Kaiba cannot read its question." };
    if (questions.length > 1) return { refusal: "No model decides this, as these are several questions at once." };
    if (asked.options.length >= MAX_OPTIONS) return { refusal: "No model decides this, as it has too many options." };
    return { goal: "answer", question: `${asked.header}\n${asked.question}`, options: asked.options, task, context };
  }

  #decided(found: Case, agent: Agent, answer: string, reason: string): Draft {
    const facts = this.#factsOf(found, agent);
    const why = `A model decided: ${reason}`;
    if (found.blocker.kind === "question") {
      const text = answerText(facts, answer);
      return { kind: "answer", agent, text, why, send: ({ host, id }, text, signal) => host.answer(id, text, signal) };
    }
    return { kind: "message", agent, text: proposalText(facts, answer), why, send: sendMessage };
  }

  /** Everything but what a model decides. Null when somebody is missing. */
  #draft(
    act: Act,
    found: Case,
    agent: Agent | null,
    coordinator: Agent | null,
    change: ModelChange | null,
    refusal: string | null,
  ): Draft | null {
    const facts = this.#factsOf(found, agent);
    const why = whyOf(facts);
    switch (act) {
      case "alert":
        return { kind: "alert", agent: null, text: alertText(facts, refusal || null), why, send: async () => {} };
      case "coordinator":
        return coordinator && { kind: "message", agent: coordinator, text: coordinatorText(facts), why, send: sendMessage };
      case "go_on":
        return agent && { kind: "message", agent, text: goOnText(facts), why, send: sendMessage };
      case "progress":
        return agent && { kind: "message", agent, text: progressText(facts), why, send: sendMessage };
      case "resume":
        return (
          agent && {
            kind: "resume",
            agent,
            text: resumeText(facts),
            why,
            send: ({ host, id }, text, signal) => host.resume(id, text, signal),
          }
        );
      case "switch": {
        if (!agent || !change) return null;
        const { to, models } = change;
        return {
          kind: "switch_model",
          agent,
          text: switchText(facts, to),
          why,
          models,
          async send({ host, id }, text, signal) {
            await host.switchModel(id, to, signal);
            signal.throwIfAborted();
            await host.resume(id, text, signal);
          },
        };
      }
      case "decide":
        return null;
    }
  }

  #factsOf({ epicId, state, blocker, thread }: Case, agent: Agent | null): Facts {
    const { node, kind, since, summary } = blocker;
    const named = new Set(summary.split(/[\s,]+/));
    return {
      epicId,
      node,
      kind,
      since,
      threadId: agent && agent.host === this.#t3 ? agent.id : null,
      resetAt: thread?.reset_at ?? null,
      // Only nodes of the epic, whatever the summary says.
      ended: kind === "released" ? Object.keys(state.nodes).map(nodeRef).filter((ref) => named.has(ref)) : [],
    };
  }
}

/** The agent, if a message gets to it, and otherwise why none does. */
async function reached(agent: Agent | null): Promise<[Agent | null, string | null]> {
  const reason = agent && (await agent.host.unreachable(agent.id));
  return reason ? [null, reason] : [agent, null];
}

const sendMessage: Draft["send"] = ({ host, id }, text, signal) => host.send(id, text, signal);

/** Also ends the wait for a host that does not listen to the signal. */
const failOn = (signal: AbortSignal): Promise<never> =>
  new Promise((_, reject) => {
    const fail = () => reject(new SendError("It was stopped or took too long, so nobody knows whether it arrived"));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });

const keyOf = (epicId: string, blockerId: string): string => `${epicId} ${blockerId}`;

export const createAutopilot = (options: AutopilotOptions): Autopilot => new LiveAutopilot(options);
