import type { EpicState, GpuClaim, WorldWait } from "../../src/shared/contracts.ts";
import type { WaitMessage } from "../../src/shared/waits.ts";
import { type EpicLog, eventId, type NodeLog } from "./log.ts";

interface Holder {
  readonly owner: string;
  readonly epic_id: string | null;
  readonly expires_at: string;
}

export const isLive = (held: Holder, now: number) => Date.parse(held.expires_at) > now;

/** Whether the agent of the node holds it. The coordinator works on the nodes without an issue. */
export function isOwn(held: { owner: string | null; epic_id: string | null }, id: string, state: EpicState): boolean {
  const owner = id.startsWith("issue:") ? `child:${id.slice("issue:".length)}` : "coordinator";
  return held.owner === owner && held.epic_id === state.epic_id;
}

/** Other names of waits for a graphics card. `name` is what the wait would be called without its past. */
export type GpuNames = readonly { readonly node: string; readonly name: string; readonly wait_id: string }[];

/** What a node waits for at a graphics card, from its events, its pending claims and the gate together. */
export interface GpuWait {
  readonly id: string;
  readonly since: string;
  /** The program that it asked for first, or null when only its events say so. */
  readonly program: string | null;
  /** Who is in the way of that, by the gate. */
  readonly blockedBy: WorldWait["blocked_by"];
  /** Whether the agent still asks the gate. */
  readonly isAsking: boolean;
  /** The names of all the events, claims and waits at the gate that are this one wait now. */
  readonly parts: readonly string[];
}

interface Input {
  readonly state: EpicState;
  readonly log: EpicLog;
  readonly claims: readonly GpuClaim[];
  /** Those that are not over. */
  readonly waits: readonly WorldWait[];
  readonly now: number;
  /** All of the epic, oldest first. */
  readonly messages: readonly Pick<WaitMessage, "node" | "wait_id" | "sent_at">[];
  readonly names: GpuNames;
}

/** The wait for a graphics card of each node that has one, also below something that counts more. */
export function gpuWaits({ state, log, claims, waits, now, messages, names }: Input): Map<string, GpuWait> {
  const pending = claims.filter((held) => held.type === "change" && held.state === "pending" && isLive(held, now));
  return new Map(
    [...log.nodes].flatMap(([id, node]) => {
      const wait = gpuWaitOf(
        node,
        [
          ...pending.filter((held) => isOwn(held, id, state)).map(askedByClaim),
          ...waits.filter((wait) => isOwn(wait, id, state)).flatMap(askedAtGate),
        ],
        messages.filter((message) => message.node === id),
        new Map(names.filter((known) => known.node === id).map(({ name, wait_id }) => [name, wait_id])),
      );
      return wait ? [[id, wait] as const] : [];
    }),
  );
}

/** A claim or a wait at the gate. Both have the same name for the same program and start. */
interface Asked {
  readonly id: string;
  readonly since: string;
  readonly pool: string;
  readonly target: string;
  readonly wait: WorldWait | null;
}
const askedByClaim = ({ pool, target, acquired_at: since }: GpuClaim): Asked => ({
  id: askedId(pool, target, since),
  since,
  pool,
  target,
  wait: null,
});
function askedAtGate(wait: WorldWait): Asked[] {
  const { resource, since } = wait;
  if (resource.kind !== "gpu") return [];
  const { pool, target } = resource;
  return [{ id: askedId(pool, target, since), since, pool, target, wait }];
}

/**
 * A claim is no event, and its file is gone when it ends. So what was one wait with it must be found again
 * without it: by the names that were stored while both were there, or by the message that was sent.
 */
function gpuWaitOf(
  log: NodeLog,
  requests: Asked[],
  messages: Input["messages"],
  names: ReadonlyMap<string, string>,
): GpuWait | null {
  const byTime = <T extends { since: string }>(list: T[]) =>
    list.sort((a, b) => Date.parse(a.since) - Date.parse(b.since));
  const asked = byTime(requests);
  const firstAsked = asked[0] ? Date.parse(asked[0].since) : Number.POSITIVE_INFINITY;
  // All that overlaps with a claim is one wait with it.
  const said = log.gpu.filter(({ end }) => end === null || Date.parse(end.ts) >= firstAsked);
  const parts = byTime([...said.map(({ first }) => ({ id: eventId(first), since: first.ts })), ...asked]);
  const [first] = parts;
  if (!first) return null;

  const ids = parts.flatMap(({ id }) => names.get(id) ?? []).concat(parts.map(({ id }) => id));
  const start = Date.parse(first.since);
  const isGpu = (id: string) => id.startsWith("gpu:") || log.gpu.some((span) => eventId(span.first) === id);
  // The first thing that the agent says or asks for after a message is its answer.
  const answered = messages.findLast(({ wait_id, sent_at }) => {
    const sent = Date.parse(sent_at);
    return isGpu(wait_id) && !log.breaks.some((ms) => sent < ms && ms < start);
  });
  const id = ids.find((known) => messages.some(({ wait_id }) => wait_id === known)) ?? answered?.wait_id ?? ids[0] ?? first.id;
  const named = log.gpu.find((span) => eventId(span.first) === id)?.first.ts ?? claimTime(id);
  const [program] = asked;
  const atGate = asked.find(({ wait, pool, target }) => wait && pool === program?.pool && target === program.target);
  return {
    id,
    since: named ?? first.since,
    program: program?.target ?? null,
    blockedBy: atGate?.wait?.blocked_by ?? [],
    isAsking: asked.some(({ wait }) => wait !== null),
    parts: parts.map((part) => part.id),
  };
}

const askedId = (pool: string, target: string, since: string) => `gpu:${pool}:${target}:${since}`;
/** `since` in such an ID. */
const claimTime = (id: string): string | undefined => /^gpu:.*:(\d{4}-\d{2}-\d{2}T.+)$/.exec(id)?.[1];
