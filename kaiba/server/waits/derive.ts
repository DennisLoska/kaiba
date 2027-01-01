import { isActive } from "../../src/shared/activity.ts";
import {
  type EpicNode,
  type EpicState,
  type GpuClaim,
  LEASE_CLASSES,
  type LeaseClass,
  TERMINAL_NODE_STATUSES,
  type WorldLease,
  type WorldWait,
} from "../../src/shared/contracts.ts";
import type { CpuJobFile } from "../../src/shared/schemas.ts";
import type { NodeWait, WaitKind, WaitLevel } from "../../src/shared/waits.ts";
import type { NodeThread } from "../../src/shared/truth.ts";
import type { SessionActivity } from "../sessions/adapter.ts";
import { type GpuWait, isLive, isOwn } from "./gpu.ts";
import { type EpicLog, eventId, type EventWait, isDone, isWaitOver, type NodeLog, type WaitSource } from "./log.ts";

/** No event reports the progress of checks, so they count as running for this long. */
const CI_MS = 2 * 60 * 60 * 1000;
const AGENT_ACTIVE_MS = 3 * 60 * 1000;

/** What the sessions of a node last said. */
export interface NodeReading {
  /** False until all of it could be read once. No level is raised before. */
  readonly isRead: boolean;
  readonly sessions: readonly SessionActivity[];
  /**
   * The question to the user that is the last entry of its session. `isOpen` is set when the provider says
   * that it still waits for the answer.
   */
  readonly question: { readonly id: string; readonly ts: string; readonly isOpen?: boolean } | null;
}

export interface WaitLimits {
  readonly warnMs: number;
  readonly stuckMs: number;
}

export interface DeriveInput {
  /** With the observed status of each node. */
  readonly state: EpicState;
  readonly log: EpicLog;
  /** Without an entry, the sessions of the node have not been read yet. */
  readonly readings: ReadonlyMap<string, NodeReading>;
  /** The thread of each node whose thread is known. */
  readonly threads?: ReadonlyMap<string, NodeThread>;
  readonly leases: readonly WorldLease[];
  readonly claims: readonly GpuClaim[];
  /** Those at the gate that are not over. */
  readonly waits: readonly WorldWait[];
  /** Of the CPU queue, by their place in the line. */
  readonly jobs?: readonly CpuJobFile[];
  /** From `gpuWaits`. */
  readonly gpu: ReadonlyMap<string, GpuWait>;
  /** The latest activity that was ever seen, by `waitKey`. */
  readonly floors: ReadonlyMap<string, number>;
  readonly now: number;
  readonly limits: WaitLimits;
}

export interface DerivedWait extends Omit<NodeWait, "offer"> {
  /** False for a node that works. Its activity still has to be remembered. */
  readonly isWait: boolean;
}

export const waitKey = (node: string, id: string): string => `${node} ${id}`;

/** Whether the epic can have waits at all. */
export const isOpenEpic = ({ epic }: EpicState): boolean =>
  epic.status !== "closed" && epic.status !== "failed";

export function canWait(node: EpicNode): boolean {
  if (node.type === "phase" || TERMINAL_NODE_STATUSES.includes(node.status)) return false;
  return node.status === "waiting" || isActive(node);
}

/** What a node waits for, before its activity is known. */
interface Cause {
  readonly on: WaitKind;
  readonly id: string;
  readonly since: string;
  readonly detail?: string | null;
  readonly target?: string | null;
  readonly leaseClass?: LeaseClass | null;
  /** Whether the agent still asks the gate for it. */
  readonly isAsking?: boolean;
}

/** All nodes that wait, in the order of the state, and those that work. */
export function deriveWaits(input: DeriveInput): DerivedWait[] {
  const { state, log, readings, floors, now, limits } = input;
  if (!isOpenEpic(state)) return [];
  return Object.entries(state.nodes).flatMap(([id, node]): DerivedWait[] => {
    const entry = log.nodes.get(id);
    if (!canWait(node) || !entry) return [];
    const reading = readings.get(id);
    const cause = causeOf(input, id, node, entry);
    const last = entry.last ?? { seq: 0, ts: state.updated_at };
    const found = cause ?? { on: "unknown" as const, id: eventId(last), since: last.ts };
    const activity = Math.max(
      lastActivity(input, id, node, entry, found),
      floors.get(waitKey(id, found.id)) ?? Number.NEGATIVE_INFINITY,
    );
    const quietMs = now - activity;
    // Without its sessions, an agent that only reports rarely would look stuck after each restart. The same
    // goes for the node that it waits for, unless that one is done and nobody reads it.
    const target = found.target ? state.nodes[found.target] : undefined;
    const isTargetRead = !target || !canWait(target) || readings.get(found.target ?? "")?.isRead;
    const level = reading?.isRead && isTargetRead ? levelOf(found.on, quietMs, limits) : "waiting";
    const lastActivityAt = new Date(activity).toISOString();
    return [
      {
        id: found.id,
        node: id,
        since: cause ? found.since : lastActivityAt,
        on: found.on,
        detail: found.detail ?? null,
        target: found.target ?? null,
        last_activity_at: lastActivityAt,
        level,
        agents: ownSessions(reading).filter(({ updatedMs }) => now - updatedMs < AGENT_ACTIVE_MS).length,
        isWait: cause !== null || level !== "waiting",
      },
    ];
  });
}

function levelOf(on: WaitKind, quietMs: number, { warnMs, stuckMs }: WaitLimits): WaitLevel {
  if (quietMs < warnMs) return "waiting";
  // No agent is stuck then, and merges wait in line.
  return quietMs < stuckMs || on === "coordinator" ? "warning" : "stuck";
}

/** The first reason that fits, or null for a node that works. */
function causeOf(input: DeriveInput, id: string, node: EpicNode, log: NodeLog): Cause | null {
  const thread = input.threads?.get(id);
  const question = openQuestion(input.readings.get(id)?.question ?? null, thread);
  if (question) return { on: "user", id: `question:${question.id}`, since: question.ts };

  const gpu = input.gpu.get(id);
  const ofGpu = ({ id: waitId, since, program, blockedBy, isAsking }: GpuWait): Cause => ({
    on: "gpu",
    id: waitId,
    since,
    detail: program,
    target: blockingNode(blockedBy, id, input.state),
    isAsking,
  });
  const leases = input.waits.filter((wait) => isOwn(wait, id, input.state)).flatMap(leaseAtGate);
  /** The wait at the gate that an event means. It does not have to say the class. */
  const atGate = ({ kind, about }: EventWait) =>
    kind === "lease" ? leases.find(({ leaseClass }) => about.length === 0 || about.includes(leaseClass)) : undefined;
  const ofLease = ({ wait, leaseClass, device }: LeaseAtGate) => ({
    leaseClass,
    detail: device ?? leaseClass,
    target: blockingNode(wait.blocked_by, id, input.state),
    isAsking: true,
  });
  const ofEvent = (wait: EventWait): Cause => {
    const { kind, first } = wait;
    if (kind === "gpu" && gpu) return ofGpu(gpu);
    const lease = atGate(wait);
    const more = lease ? ofLease(lease) : details(wait, node, input.state);
    return { on: kind, id: eventId(first), since: first.ts, ...more };
  };
  const causes = log.causes.filter(
    ({ source, wait }) => !isWaitOver(wait, input.state) && !isOvertaken(source, wait, log, thread),
  );
  const strong = causes.find(({ source }) => source === "named" || source === "council" || source === "ci");
  if (strong) return ofEvent(strong.wait);
  if (gpu?.program) return ofGpu(gpu);
  const job = input.jobs?.find((job) => job.state === "waiting" && isOwn(job, id, input.state));
  // The same command that asks again keeps its time, and gets another ID.
  if (job) return { on: "cpu", id: `cpu:${job.since}`, since: job.since, detail: job.name, isAsking: true };
  const said = causes.find(({ wait }) => atGate(wait));
  if (said) return ofEvent(said.wait);
  const [lease] = leases;
  if (lease) {
    const { leaseClass, scope, wait } = lease;
    const name = scope === null ? leaseClass : `${leaseClass}:${scope}`;
    return { on: "lease", id: `lease:${name}:${wait.since}`, since: wait.since, ...ofLease(lease) };
  }
  const [weak] = causes;
  if (weak) return ofEvent(weak.wait);
  // Its log says that it works, and its thread does not.
  return node.status === "waiting" && thread
    ? { on: "unknown", id: `thread:${thread.since}`, since: thread.since }
    : null;
}

/** The question of the thread, or else the one that its session ends with. */
function openQuestion(said: NodeReading["question"], thread: NodeThread | undefined): NodeReading["question"] {
  if (thread?.question) return { id: thread.question.asked_at, ts: thread.question.asked_at };
  if (!said || said.isOpen || !thread) return said;
  // Nobody can answer it any more when its run has ended.
  const hasEnded = thread.state !== "running" && Date.parse(thread.since) >= Date.parse(said.ts);
  return hasEnded ? null : said;
}

/** Whether the agent has started to work again after it said that. A council and checks go on. */
function isOvertaken(source: WaitSource, wait: EventWait, log: NodeLog, thread: NodeThread | undefined): boolean {
  if (thread?.state !== "running" || source === "council" || source === "ci") return false;
  const isStated = source === "named" || source === "text";
  const said = (isStated && log.stated?.latest) || wait.first;
  return Date.parse(thread.since) > Date.parse(said.ts);
}

interface LeaseAtGate {
  readonly wait: WorldWait;
  readonly leaseClass: LeaseClass;
  readonly scope: string | null;
  readonly device: string | null;
}
function leaseAtGate(wait: WorldWait): LeaseAtGate[] {
  const { resource } = wait;
  if (resource.kind !== "lease") return [];
  return [{ wait, leaseClass: resource.class, scope: resource.scope, device: resource.device }];
}

/** The first holder that is another node of the epic. Nobody knows which node the coordinator works on. */
function blockingNode(holders: WorldWait["blocked_by"], own: string, state: EpicState): string | null {
  const nodes = holders.flatMap(({ owner, epic_id }) =>
    epic_id === state.epic_id && owner.startsWith("child:") ? [`issue:${owner.slice("child:".length)}`] : [],
  );
  return nodes.find((node) => node !== own && Object.hasOwn(state.nodes, node)) ?? null;
}

/** Only numbers, IDs and classes that were checked, as `messageText` repeats it to an agent. */
function details(
  { kind: on, about: all }: EventWait,
  node: EpicNode,
  state: EpicState,
): Pick<Cause, "detail" | "target" | "leaseClass"> {
  const about = all.find((name) => !isDone(state.nodes[name])) ?? null;
  if (on === "ci") return { detail: node.pr ? `PR #${node.pr.number}` : null };
  if (on === "lease") return { leaseClass: LEASE_CLASSES.find((known) => known === about) ?? null, detail: about };
  if (on !== "child" || about === null) return {};
  if (about.startsWith("round ")) return { detail: `Council ${about}` };
  const target = Object.hasOwn(state.nodes, about) ? about : null;
  return { target, detail: target && nodeRef(target) };
}

/** `#554` for the node of an issue with that number. */
export const nodeRef = (id: string): string => (/^issue:\d+$/.test(id) ? `#${id.slice("issue:".length)}` : id);

/** The last sign of life of what the node waits for. */
function lastActivity(input: DeriveInput, id: string, node: EpicNode, log: NodeLog, cause: Cause): number {
  const { state, leases, claims, now } = input;
  const since = Date.parse(cause.since);
  const { on, target } = cause;
  if (on === "user" || on === "coordinator") return Math.max(since, lastEvent(log));
  const times = [since, lastEvent(log), lastSession(input, id)];
  // It asked within the last minutes, or the wait would be over.
  if (cause.isAsking) times.push(now);

  if (on === "child" && target) {
    const other = input.log.nodes.get(target);
    times.push(other ? lastEvent(other) : since, lastSession(input, target));
  }
  if (on === "ci") {
    const changed = log.ci ? Date.parse(log.ci.ts) : Number.NEGATIVE_INFINITY;
    // Checks that ended before the agent last said so are not those that it waits for.
    const said = log.stated?.kind === "ci" ? Math.max(since, Date.parse(log.stated.latest.ts)) : since;
    const start = node.ci?.state === "pending" ? changed : changed <= said ? said : null;
    if (start !== null) times.push(Math.min(now, start + CI_MS));
  }
  if (on === "lease" && cause.leaseClass) {
    const repo = node.repo ?? state.epic.repo;
    const isHeld = leases.some(
      (lease) =>
        lease.class === cause.leaseClass &&
        (lease.scope === null || lease.scope === repo) &&
        !lease.stale &&
        isLive(lease, now) &&
        !isOwn(lease, id, state),
    );
    if (isHeld) times.push(now);
  }
  if (on === "gpu") {
    const live = claims.filter((claim) => isLive(claim, now));
    const pools = new Set(
      live.filter((claim) => claim.type === "change" && isOwn(claim, id, state)).map(({ pool }) => pool),
    );
    const isUsed = live.some(
      (claim) => claim.type === "use" && pools.has(claim.pool) && !isOwn(claim, id, state),
    );
    if (isUsed) times.push(now);
  }
  return Math.max(...times);
}

/** One that only mentions the node can be that of any other agent. */
const ownSessions = (reading: NodeReading | undefined): readonly SessionActivity[] =>
  (reading?.sessions ?? []).filter(({ matchType }) => matchType !== "mention");

const lastEvent = ({ last }: NodeLog): number => (last ? Date.parse(last.ts) : Number.NEGATIVE_INFINITY);

/** The start and the end of a run count like a change of the session. */
function lastSession({ readings, threads }: DeriveInput, id: string): number {
  const thread = threads?.get(id);
  return Math.max(
    ...ownSessions(readings.get(id)).map(({ updatedMs }) => updatedMs),
    thread ? Date.parse(thread.since) : Number.NEGATIVE_INFINITY,
  );
}
