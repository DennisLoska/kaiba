import type { GpuClaim, WaitFile, WaitResource, WorldLease, WorldWait } from "../src/shared/contracts.ts";
import { waitFileSchema } from "../src/shared/schemas.ts";
import { readJsonFiles } from "./fs-util.ts";

/** A valid file in `agent-world/waits/` with its name. Only `epic-gate` writes them. */
export interface GateWait extends WaitFile {
  readonly id: string;
}

/** Every valid wait file, also those that are over. */
export async function readGateWaits(waitsDir: string): Promise<GateWait[]> {
  const files = await readJsonFiles(waitsDir, waitFileSchema);
  return files.flatMap(({ name, value }) => (/^[0-9a-f]{32}$/.test(name) ? [{ ...value, id: name }] : []));
}

type Holder = Pick<WorldWait, "owner" | "epic_id">;
type Request = Holder & Pick<WorldWait, "resource" | "reason">;
/** What agents hold and want now. */
interface Host {
  readonly leases: readonly WorldLease[];
  readonly claims: readonly GpuClaim[];
  readonly requests: readonly Request[];
}

const isSameHolder = (a: Holder, b: Holder) => a.owner === b.owner && a.epic_id === b.epic_id;

/**
 * The waits that are not over, oldest first. A file says who was in the way when the agent last asked, so
 * this looks at who still is.
 */
export function worldWaits(
  files: readonly GateWait[],
  leases: readonly WorldLease[],
  claims: readonly GpuClaim[],
  nowIso: string,
): WorldWait[] {
  const isLive = ({ expires_at }: { expires_at: string }) => expires_at > nowIso;
  const live = files
    .filter(isLive)
    // Times in this form sort as text.
    .sort((a, b) => (`${a.since} ${a.id}` < `${b.since} ${b.id}` ? -1 : 1));
  const liveClaims = claims.filter(isLive);
  const host: Host = {
    leases: leases.filter((lease) => !lease.stale && isLive(lease)),
    claims: liveClaims,
    requests: [...live, ...liveClaims.flatMap(pendingRequest)],
  };
  return live.map((wait) => ({
    id: wait.id,
    owner: wait.owner,
    epic_id: wait.epic_id,
    resource: wait.resource,
    reason: wait.reason,
    blocked_by: blockersOf(wait, host),
    deadlock: wait.state === "deadlock" && wait.deadlock && isCircle(wait.deadlock, host) ? wait.deadlock : null,
    since: wait.since,
    asked_at: wait.asked_at,
    expires_at: wait.expires_at,
  }));
}

/** An older `epic-gate` writes no wait file for a change that is pending. */
function pendingRequest(claim: GpuClaim): Request[] {
  if (claim.type !== "change" || claim.state !== "pending") return [];
  const { owner, epic_id, pool, target } = claim;
  return [{ owner, epic_id, resource: { kind: "gpu", type: "change", pool, target, need_bytes: null }, reason: "in-use" }];
}

function blockersOf(wait: GateWait, host: Host): Holder[] {
  const { resource, reason, blocked_by: stored } = wait;
  if (reason === "turn") {
    const others = host.requests.filter((other) => isSameLine(other.resource, resource));
    return stored.filter((name) => others.some((other) => isSameHolder(other, name)));
  }
  const holders = holdersOf(wait, host);
  if (resource.kind === "gpu") return stored.filter((name) => holders.some((holder) => isSameHolder(holder, name)));
  // Nobody is in the way of a database that does not fit without the others either.
  if (reason === "space" && stored.length === 0) return [];
  return holders
    .filter((holder, index) => holders.findIndex((other) => isSameHolder(other, holder)) === index)
    .filter((holder) => reason !== "space" || !isSameHolder(holder, wait))
    .map(({ owner, epic_id }) => ({ owner, epic_id }));
}

/** Everybody who holds what the request is for now. */
function holdersOf({ resource, reason }: Request, { leases, claims }: Host): readonly Holder[] {
  if (resource.kind === "gpu") {
    return claims.filter(({ pool, target, type }) => {
      if (reason === "no-room") return pool === resource.pool;
      // A program can be on two cards, so its name counts.
      return target === resource.target && (reason !== "change" || type === "change");
    });
  }
  const all = leases.filter((lease) => lease.class === resource.class && lease.scope === resource.scope);
  if (resource.device === null) return all;
  const named = all.filter(({ device }) => device === resource.device);
  return named.length > 0 || reason === "device" ? named : all;
}

/** Whether two requests can wait for a turn at the same thing. Space on a card is one line. */
function isSameLine(a: WaitResource, b: WaitResource): boolean {
  if (a.kind === "gpu") return b.kind === "gpu" && (a.pool === b.pool || a.target === b.target);
  return b.kind === "lease" && a.class === b.class && a.scope === b.scope;
}

function isSameResource(a: WaitResource, b: WaitResource): boolean {
  if (a.kind === "gpu") return b.kind === "gpu" && a.type === b.type && a.pool === b.pool && a.target === b.target;
  return b.kind === "lease" && a.class === b.class && a.scope === b.scope && a.device === b.device;
}

/** Whether each agent still waits for something that the next one holds. */
function isCircle({ cycle }: NonNullable<WorldWait["deadlock"]>, host: Host): boolean {
  const isClosed = cycle.every((agent, index) => {
    const next = cycle[(index + 1) % cycle.length] ?? agent;
    return host.requests.some(
      (request) =>
        isSameHolder(request, agent) &&
        isSameResource(request.resource, agent.resource) &&
        holdersOf(request, host).some((holder) => isSameHolder(holder, next)),
    );
  });
  return isClosed && cycle.length > 0;
}
