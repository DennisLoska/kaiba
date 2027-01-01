import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { createTestRouter, type Script, scriptedProvider } from "@pelen/kit/testing";
import { type Autopilot, createAutopilot } from "../../../server/autopilot/index.ts";
import { type HostAdapter, stateKey } from "../../../server/autopilot/hosts.ts";
import { loadConfig } from "../../../server/config.ts";
import { KaibaDb } from "../../../server/db.ts";
import type { SessionService } from "../../../server/sessions/service.ts";
import type { T3Reader, T3Thread } from "../../../server/sessions/t3-reader.ts";
import { createTruth } from "../../../server/truth/index.ts";
import { toThread } from "../../../server/truth/status.ts";
import { createWaitTracker } from "../../../server/waits/tracker.ts";
import { type AutopilotSettings, DEFAULT_AUTOPILOT } from "../../../src/shared/autopilot.ts";
import type { EpicState } from "../../../src/shared/contracts.ts";
import type { AgentSession } from "../../../src/shared/sessions.ts";
import { makeTempDir } from "../sessions/helpers.ts";
import { t3Thread } from "../truth/helpers.ts";
import { at, type Draft, EPIC, history, iso, patch43, stateOf } from "../waits/helpers.ts";

export const url = (id: string) => `t3-thread://v2/here/${id}`;
const LINK = { thread: { url: url("a"), status: "running" } };
/** The epic says which thread `issue:43` has. */
export const LINKED: Draft = { min: 0, patch: patch43(LINK) };
/** The same, and `issue:44` is done, so it cannot stand in the way. */
export const ALONE: Draft = { min: 0, patch: { nodes: { "issue:43": LINK, "issue:44": { status: "passed" } } } };
/** A run of a thread that has ended, in minutes. */
export const ended = (start: number, end: number, extra: Partial<NonNullable<T3Thread["run"]>> = {}) => ({
  run: { status: "completed", startedAt: iso(start), endedAt: iso(end), failure: null, ...extra },
});
export const limited = (end: number, resetAt: string | null) =>
  ended(1, end, { status: "failed", failure: { class: "usage_limit", resetAt } });
export const asking = (min: number, question: string, ...labels: string[]) => ({
  runningSince: iso(1),
  question: {
    id: `request:${min}`,
    askedAt: iso(min),
    questions: [{ header: "Plan", question, options: labels.map((label) => ({ label, description: "" })) }],
  },
});
export const ON: AutopilotSettings = { ...DEFAULT_AUTOPILOT, enabled: true };

export interface Sent {
  how: string;
  id: string;
  text: string;
}

const cleanups: (() => unknown)[] = [];
/** For `afterEach` of every file. A hook in here would only run for the first file that imports this one. */
export async function cleanUp(): Promise<void> {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
}

/**
 * A Kaiba with one epic whose nodes `issue:43` and `issue:44` run since minute 0. Thread `a` is that of
 * `issue:43`, and `boss` the coordinator. The truth and the waits are real, and the hosts and the model are not.
 */
export async function setup({
  drafts = [ALONE] as Draft[],
  threads = {} as Record<string, Partial<T3Thread>>,
  settings = ON,
  script = [] as Script,
  sessions = [] as Partial<AgentSession>[],
  t3 = true,
} = {}) {
  const root = await makeTempDir();
  const source = join(root, "app/.git/info/epics", EPIC);
  await mkdir(source, { recursive: true });
  const dbPath = join(root, "kaiba", "kaiba.sqlite");
  await mkdir(dirname(dbPath));
  const clock = { min: 1 };
  const now = () => at(clock.min);
  const host = {
    threads: { boss: {}, a: { launchedFrom: "boss" }, ...threads } as Record<string, Partial<T3Thread>>,
    sessions,
    sent: [] as Sent[],
    /** What was read, by name. */
    reads: [] as string[],
    /** What each message waits for. */
    onSend: async (_sent: Sent): Promise<void> => {},
    /** Right before the last look at the agents. */
    onCheck: () => {},
    model: null as { provider: string; model: string } | null,
    isUnread: false,
    /** Why no message gets to an agent, by its ID. */
    lost: {} as Record<string, string>,
  };
  const all = () => Object.entries(host.threads).map(([id, fields]) => t3Thread({ id, title: id, ...fields }));
  const reader = {
    async read() {
      host.reads.push("t3");
      if (host.isUnread) throw new Error("No database");
      const list = all();
      return { threads: list, byId: new Map(list.map((thread) => [thread.id, thread])), environment: "here", at: now() };
    },
    close() {},
  } as unknown as T3Reader;
  const config = {
    ...loadConfig({ HOME: root, KAIBA_DB_PATH: dbPath, KAIBA_T3_SESSIONS: t3 ? "1" : "0", T3_USERDATA_DIR: join(root, "t3") }),
  };
  const connect = () => {
    const db = new KaibaDb(dbPath);
    cleanups.push(() => db.close());
    return db;
  };
  const db = connect();

  const events = [...drafts];
  const ingest = (change: (state: EpicState) => void = () => {}) => {
    const list = history(...events);
    const state = stateOf(list);
    change(state);
    db.reingestEpic({ epicId: EPIC, sourceDir: source, state, events: list, hazards: [], handoffs: [], summary: null, cursors: [] });
  };
  ingest();
  const add = (...more: Draft[]) => {
    events.push(...more);
    ingest();
  };

  const adapterOf = (id: HostAdapter["id"]): HostAdapter => {
    const deliver = (how: string) => async (agent: string, text: string) => {
      const sent = { how: id === "t3code" ? how : `${how} ${id}`, id: agent, text };
      host.sent.push(sent);
      await host.onSend(sent);
    };
    return {
      id,
      capabilities: new Set(id === "t3code" ? ["send", "answer", "resume", "switchModel"] : ["send", "resume"]),
      unreachable: async (agent) => host.lost[agent] ?? null,
      async check(agents) {
        host.onCheck();
        for (const { id: agent, thread, isHelper } of id === "t3code" ? agents : []) {
          const found = all().find((candidate) => candidate.id === agent);
          const shown = found && toThread(found, "", "event").shown;
          if (!shown) return "gone";
          if (isHelper ? shown.state === "asking" || shown.state === "limited" : !thread || stateKey(shown) !== stateKey(thread)) {
            return "changed";
          }
        }
        return null;
      },
      send: deliver("send"),
      answer: deliver("answer"),
      resume: deliver("resume"),
      switchModel: async (agent, to) => deliver("switch")(agent, `${to.provider}/${to.model}`),
      modelOf: async () => host.model,
    };
  };

  const provider = scriptedProvider("anthropic", script);
  const rig = createTestRouter({ providers: [provider] });
  const published: string[] = [];
  /** Another Kaiba with the same files. */
  const start = (database = db): Autopilot => {
    const service = {
      activity: async () => ({ sessions: [], failed: [] }),
      lastEntry: async () => null,
      strongMatches: async () => ({ sessions: host.sessions as AgentSession[], isComplete: true }),
      hasRoom: () => false,
      send: () => null,
    } as unknown as SessionService;
    const truth = createTruth({
      config,
      db: database,
      waits: (stored) => waits.view(stored).waits,
      publish: () => {},
      now,
      ...(t3 ? { reader } : {}),
    });
    const waits = createWaitTracker({
      db: database,
      sessions: service,
      observe: (stored) => truth.apply(stored),
      readThreads: (stored) => truth.threads(stored),
      readLeases: async () => [],
      readClaims: async () => [],
      readWaits: async () => [],
      publish: () => {},
      settings: config.waits,
      now,
    });
    const t3Host = adapterOf("t3code");
    const autopilot = createAutopilot({
      config,
      db: database,
      sessions: service,
      truth,
      waits,
      router: rig.router,
      hosts: { t3: t3 ? t3Host : null, session: adapterOf },
      publish: (epicId) => published.push(epicId),
      now,
    });
    cleanups.push(async () => {
      await autopilot.stop();
      await waits.stop();
      await truth.stop();
    });
    looks.set(autopilot, async () => {
      await truth.refresh();
      await waits.refresh();
    });
    return autopilot;
  };
  const looks = new Map<Autopilot, () => Promise<void>>();
  const main = start();
  if (settings !== DEFAULT_AUTOPILOT) main.setSettings(settings);

  /** One look at this minute. Without a look at the host first, it knows nothing. */
  const tickAt = async (min: number, autopilot = main) => {
    clock.min = min;
    await looks.get(autopilot)?.();
    await autopilot.tick();
  };
  /** A look every five minutes, which is no suspended host. */
  const passTo = async (min: number, autopilot = main) => {
    while (clock.min < min) await tickAt(Math.min(min, clock.min + 2), autopilot);
  };
  /** The latest last: the step, the kind, the target and the status. */
  const log = (autopilot = main) =>
    autopilot
      .view()
      .actions.toReversed()
      .map(({ step, kind, target, status }) => `${step} ${kind} ${target.replace("t3-thread://v2/here/", "")} ${status}`);
  return { autopilot: main, start, connect, db, dbPath, host, clock, add, ingest, provider, published, tickAt, passTo, log, root };
}
