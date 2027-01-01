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
import type { EpicLog, Mark, NodeLog } from "./log.ts";

/** No event reports the progress of checks, so they count as running for this long. */
const CI_MS = 2 * 60 * 60 * 1000;
const AGENT_ACTIVE_MS = 3 * 60 * 1000;

/** What the sessions of a node last said. */
export interface NodeReading {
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
    // Without its sessions, an agent that only reports rarely would look stuck after each restart.
    const level = reading ? levelOf(found.on, quietMs, limits) : "waiting";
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

const eventId = ({ seq }: Mark) => `event:${seq}`;
const fromEvent = (mark: Mark) => ({ id: eventId(mark), since: mark.ts });

/** The first reason that fits, or null for a node that works. */
function causeOf(input: DeriveInput, id: string, node: EpicNode, log: NodeLog): Cause | null {
  const { state, readings, claims, now } = input;
  const question = readings.get(id)?.question;
  if (question) return { on: "user", id: `question:${question.id}`, since: question.ts };

  if (log.named) {
    const { kind, node: named, leaseClass } = log.named;
    const target = named && named !== id && Object.hasOwn(state.nodes, named) ? named : null;
    return { on: kind, ...fromEvent(log.named), ...details(kind, node, target, leaseClass) };
  }
  if (node.council && node.council.verdict === undefined && log.council) {
    return { on: "child", ...fromEvent(log.council), detail: `Council round ${node.council.round}` };
  }
  if (node.ci?.state === "pending" && log.ci) {
    return { on: "ci", ...fromEvent(log.ci), ...details("ci", node, null, null) };
  }
  const claim = claims.find(
    (held) => held.type === "change" && held.state === "pending" && isLive(held, now) && isOwn(held, id, state),
  );
  if (claim) {
    const { pool, target, acquired_at } = claim;
    return { on: "gpu", id: `gpu:${pool}:${target}:${acquired_at}`, since: acquired_at, detail: target };
  }
  if (log.finished) return { on: "coordinator", ...fromEvent(log.finished) };

  const texts = [
    log.said && { mark: log.said, text: log.said.summary },
    log.activity && { mark: log.activity, text: node.activity ?? "" },
  ]
    .filter((entry) => entry !== null)
    .sort((a, b) => b.mark.seq - a.mark.seq);
  for (const { mark, text } of texts) {
    const found = waitInText(text, id, state);
    if (found) {
      const { on, target, leaseClass } = found;
      return { on, ...fromEvent(mark), ...details(on, node, target, leaseClass) };
    }
  }
  return log.waiting && { on: "unknown", ...fromEvent(log.waiting) };
}

/** Only numbers, IDs and classes that were checked, as `messageText` repeats it to an agent. */
function details(
  on: WaitKind,
  node: EpicNode,
  target: string | null,
  leaseClass: LeaseClass | null,
): Pick<Cause, "detail" | "target" | "leaseClass"> {
  if (on === "child") return { target, detail: target && nodeRef(target) };
  if (on === "ci") return { detail: node.pr ? `PR #${node.pr.number}` : null };
  return on === "lease" ? { leaseClass, detail: leaseClass } : {};
}

/** `#554` for the node of an issue with that number. */
const nodeRef = (id: string): string => (/^issue:\d+$/.test(id) ? `#${id.slice("issue:".length)}` : id);

const SAYS_WAIT =
  /(?<!\b(?:not|no longer|stopped|done|finished|without|instead of)\s)\b(?:wait(?:s|ing)?|blocked)\s+(?:for|on|by|until)\b/gi;
const CLAUSE_END = /[.;!?](?:\s|$)|\n/;
const THINGS: readonly [WaitKind, RegExp][] = [
  ["ci", /\b(?:ci|checks|pipeline)\b/i],
  ["lease", /\b(?:leases?|emulators?)\b/i],
  ["gpu", /\b(?:gpus?|vram)\b/i],
];
const LEASE_WORDS: readonly [LeaseClass, RegExp][] = [
  ["emulators", /\bemulators?\b/i],
  ["heavy-tmp-db", /\b(?:database|temp db|tmp db)\b/i],
  ["repo-release", /\brelease lease\b/i],
  ["repo-migration", /\bmigration lease\b/i],
];

/** What a text such as `Round 1 fixed, waiting for CI` names first after the word for waiting. */
function waitInText(
  text: string,
  id: string,
  { nodes }: EpicState,
): { on: WaitKind; target: string | null; leaseClass: LeaseClass | null } | null {
  for (const verb of text.matchAll(SAYS_WAIT)) {
    const rest = text.slice(verb.index + verb[0].length);
    const end = rest.search(CLAUSE_END);
    const clause = end === -1 ? rest : rest.slice(0, end);
    const found: { at: number; on: WaitKind; target: string | null }[] = [];
    for (const [on, pattern] of THINGS) {
      const at = clause.search(pattern);
      if (at !== -1) found.push({ at, on, target: null });
    }
    for (const { index, 1: key = "" } of clause.matchAll(/#([a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)/gi)) {
      const target = `issue:${key.toLowerCase()}`;
      if (target !== id && Object.hasOwn(nodes, target)) found.push({ at: index, on: "child", target });
    }
    const [first] = found.sort((a, b) => a.at - b.at);
    if (first) {
      const { on, target } = first;
      return { on, target, leaseClass: on === "lease" ? leaseClassIn(clause) : null };
    }
  }
  return null;
}

function leaseClassIn(clause: string): LeaseClass | null {
  const named = LEASE_CLASSES.find((leaseClass) => clause.toLowerCase().includes(leaseClass));
  return named ?? LEASE_WORDS.find(([, pattern]) => pattern.test(clause))?.[0] ?? null;
}

interface Holder {
  readonly owner: string;
  readonly epic_id: string | null;
  readonly expires_at: string;
}

const isLive = (held: Holder, now: number) => Date.parse(held.expires_at) > now;

/** Whether the agent of the node holds it. The coordinator works on the nodes without an issue. */
function isOwn(held: Holder, id: string, state: EpicState): boolean {
  const owner = id.startsWith("issue:") ? `child:${id.slice("issue:".length)}` : "coordinator";
  return held.owner === owner && held.epic_id === state.epic_id;
}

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
    // Checks that ended before the wait began are not those that it is for.
    const start = node.ci?.state === "pending" ? changed : changed <= since ? since : null;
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
