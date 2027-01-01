import type { WorldAgents, WorldLease, WorldQuota } from "../../shared/contracts.ts";
import { AGENT_LABELS, leaseClock, quotaState } from "../dashboard/world.ts";

// What comes first in the cards of the world. `now` is the time of the server, see `serverTime`.

/** A time as a number that sorts after every other one when there is none. */
const orLast = (ts: string | null) => (ts === null ? Number.POSITIVE_INFINITY : Date.parse(ts));
/** Also for two infinite numbers, whose difference is not a number. */
const compare = (a: number, b: number) => (a === b ? 0 : a < b ? -1 : 1);

/** Stale leases first, as somebody has to look at them, and then the one that ends next. */
export function bySoonestEnd(leases: readonly WorldLease[], now: number): WorldLease[] {
  const rank = (lease: WorldLease) => (leaseClock(lease, now).stale ? 0 : 1);
  return [...leases].sort(
    (a, b) =>
      compare(rank(a), rank(b)) || compare(orLast(a.expires_at), orLast(b.expires_at)),
  );
}

export interface QuotaPool {
  pool: WorldQuota;
  state: WorldQuota["state"];
}

const QUOTA_ORDER: readonly WorldQuota["state"][] = ["exhausted", "recovered", "available"];

/** Every pool: those that cannot be used first, and of them the one that is back next. */
export function quotaPools(quota: readonly WorldQuota[], now: number): QuotaPool[] {
  return quota
    .map((pool) => ({ pool, state: quotaState(pool, now) }))
    .sort(
      (a, b) =>
        compare(QUOTA_ORDER.indexOf(a.state), QUOTA_ORDER.indexOf(b.state)) ||
        (a.state === "exhausted"
          ? compare(orLast(a.pool.retry_after), orLast(b.pool.retry_after))
          : 0),
    );
}

/** The name of a provider. The ledger is written by hand, so it can have one that Kaiba does not know. */
export const providerName = (provider: string): string =>
  Object.hasOwn(AGENT_LABELS, provider)
    ? AGENT_LABELS[provider as keyof typeof AGENT_LABELS]
    : provider;

/** How many agents run. Null when nobody knows, as an unknown count is not a zero. */
export function agentsTotal(agents: readonly WorldAgents[]): {
  running: number | null;
  /** The providers that are not in the count. */
  unknown: string[];
} {
  const known = agents.flatMap(({ running }) => running ?? []);
  return {
    running: known.length > 0 ? known.reduce((sum, count) => sum + count, 0) : null,
    unknown: agents
      .filter(({ running }) => running === null)
      .map(({ provider }) => providerName(provider)),
  };
}
