import { isActive } from "../../src/shared/activity.ts";
import {
  type EpicNode,
  type EpicState,
  type GpuClaim,
  LEASE_CLASSES,
  type LeaseClass,
  TERMINAL_NODE_STATUSES,
  type WorldLease,
} from "../../src/shared/contracts.ts";
import type { NodeWait, WaitKind, WaitLevel } from "../../src/shared/waits.ts";
import type { SessionActivity } from "../sessions/adapter.ts";
import { type GpuWait, isLive, isOwn } from "./gpu.ts";
import { type EpicLog, eventId, type EventWait, type NodeLog } from "./log.ts";

/** No event reports the progress of checks, so they count as running for this long. */
const CI_MS = 2 * 60 * 60 * 1000;
const AGENT_ACTIVE_MS = 3 * 60 * 1000;

/** What the sessions of a node last said. */
export interface NodeReading {
  /** False until all of it could be read once. No level is raised before. */
  readonly isRead: boolean;
  readonly sessions: readonly SessionActivity[];
  /** The question to the user that is the last entry of its session. */
  readonly question: { readonly id: string; readonly ts: string } | null;
}

export interface WaitLimits {
  readonly warnMs: number;
  readonly stuckMs: number;
}

export interface DeriveInput {
  readonly state: EpicState;
  readonly log: EpicLog;
  /** Without an entry, the sessions of the node have not been read yet. */
  readonly readings: ReadonlyMap<string, NodeReading>;
  readonly leases: readonly WorldLease[];
  readonly claims: readonly GpuClaim[];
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
        agents: (reading?.sessions ?? []).filter(({ updatedMs }) => now - updatedMs < AGENT_ACTIVE_MS).length,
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
  const question = input.readings.get(id)?.question;
  if (question) return { on: "user", id: `question:${question.id}`, since: question.ts };

  const gpu = input.gpu.get(id);
  const ofGpu = ({ id, since, claim }: GpuWait): Cause => ({ on: "gpu", id, since, detail: claim?.target ?? null });
  const ofEvent = ({ kind, about, first }: EventWait): Cause =>
    kind === "gpu" && gpu
      ? ofGpu(gpu)
      : { on: kind, id: eventId(first), since: first.ts, ...details(kind, about, node, input.state) };
  const strong = log.causes.find(({ source }) => source === "named" || source === "council" || source === "ci");
  if (strong) return ofEvent(strong.wait);
  if (gpu?.claim) return ofGpu(gpu);
  const [weak] = log.causes;
  return weak ? ofEvent(weak.wait) : null;
}

/** Only numbers, IDs and classes that were checked, as `messageText` repeats it to an agent. */
function details(
  on: WaitKind,
  about: string | null,
  node: EpicNode,
  state: EpicState,
): Pick<Cause, "detail" | "target" | "leaseClass"> {
  if (on === "ci") return { detail: node.pr ? `PR #${node.pr.number}` : null };
  if (on === "lease") return { leaseClass: LEASE_CLASSES.find((known) => known === about) ?? null, detail: about };
  if (on !== "child" || about === null) return {};
  if (about.startsWith("round ")) return { detail: `Council ${about}` };
  const target = Object.hasOwn(state.nodes, about) ? about : null;
  return { target, detail: target && nodeRef(target) };
}

/** `#554` for the node of an issue with that number. */
const nodeRef = (id: string): string => (/^issue:\d+$/.test(id) ? `#${id.slice("issue:".length)}` : id);

/** The last sign of life of what the node waits for. */
function lastActivity(input: DeriveInput, id: string, node: EpicNode, log: NodeLog, cause: Cause): number {
  const { state, leases, claims, now } = input;
  const since = Date.parse(cause.since);
  const { on, target } = cause;
  if (on === "user" || on === "coordinator") return Math.max(since, lastEvent(log));
  const times = [since, lastEvent(log), lastSession(input, id)];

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

const lastEvent = ({ last }: NodeLog): number => (last ? Date.parse(last.ts) : Number.NEGATIVE_INFINITY);

function lastSession({ readings }: DeriveInput, id: string): number {
  return Math.max(...(readings.get(id)?.sessions ?? []).map(({ updatedMs }) => updatedMs));
}
