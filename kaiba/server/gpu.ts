import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  GpuChangeClaim,
  GpuClaim,
  GpuUseClaim,
  WorldGpu,
  WorldGpuWorkload,
} from "../src/shared/contracts.ts";
import { gpuClaimSchema, parse } from "../src/shared/schemas.ts";
import { listDir, regularFileStat } from "./fs-util.ts";
import {
  type ClientWork,
  type GpuMeasurement,
  type GpuOptions,
  type MeasuredCard,
  measureGpus,
} from "./gpu-measure.ts";

export { type GpuOptions, measureGpus, workloadName } from "./gpu-measure.ts";

const MEASUREMENT_TTL_MS = 5_000;
/** From this age on, a measurement is not shown as the current one any more. */
const MEASUREMENT_MAX_AGE_MS = 30_000;
/** So long, a workload counts as active after it worked, and two measurements belong together. */
const ACTIVITY_WINDOW_MS = 60_000;
/** The desktop itself keeps a card busy for about 1% of the time. */
const MIN_BUSY_SHARE = 0.1;
/** Smaller workloads are not worth a row, and smaller movements are not worth a message. */
const STEP_BYTES = 256 * 1024 ** 2;

export const gpuSteps = (bytes: number): number => Math.floor(bytes / STEP_BYTES + 0.5);

/** The cards of this host, what holds their memory, and who has a claim on it. */
export async function readGpus(options: GpuOptions): Promise<WorldGpu[] | null> {
  const [reading, claims] = await Promise.all([
    latestReading(options),
    readGpuClaims(options.gpuDir),
  ]);
  return gpuView(reading, claims, new Date((options.now ?? Date.now)()).toISOString());
}

/** Every valid claim, also those that are over. */
export async function readGpuClaims(gpuDir: string): Promise<GpuClaim[]> {
  // A dotfile is an unfinished write.
  const files = (await listDir(gpuDir)).filter((entry) => /^[^.].*\.json$/.test(entry));
  const claims = await Promise.all(
    files.map(async (entry) => {
      const path = join(gpuDir, entry);
      if (!(await regularFileStat(path))) return null;
      try {
        return parse(gpuClaimSchema, JSON.parse(await readFile(path, "utf8")));
      } catch {
        return null;
      }
    }),
  );
  return claims.filter((claim) => claim !== null);
}

export function gpuView(
  { measurement, activity }: GpuReading,
  claims: readonly GpuClaim[],
  nowIso: string,
): WorldGpu[] | null {
  if (!measurement.available) return null;

  const live = Map.groupBy(
    claims.filter((claim) => claim.expires_at > nowIso),
    (claim) => claim.pool,
  );
  const known = new Set(measurement.cards.map(({ id }) => id));
  const cards = [
    ...measurement.cards,
    ...[...live.keys()].filter((id) => !known.has(id)).map(unlistedCard),
  ];
  return cards
    .map((card) => ({
      optional: card.optional,
      gpu: cardView(card, live.get(card.id) ?? [], measurement.at, activity),
    }))
    .filter(({ optional, gpu }) => !optional || gpu.workloads.length > 0)
    .map(({ gpu }) => gpu)
    .sort((a, b) => compareText(a.id, b.id));
}

const unlistedCard = (id: string): MeasuredCard => ({
  id,
  name: `GPU ${id}`,
  total_bytes: null,
  used_bytes: null,
  measured: false,
  optional: true,
  workloads: new Map(),
  work: { kind: "now", busy: new Map() },
});

function cardView(
  card: MeasuredCard,
  claims: readonly GpuClaim[],
  measuredAt: number,
  activity: GpuActivity,
): WorldGpu {
  const byTarget = Map.groupBy(claims, (claim) => claim.target);
  const names = new Set(byTarget.keys());
  if (card.measured) {
    for (const [name, bytes] of card.workloads) if (bytes >= STEP_BYTES) names.add(name);
  }
  const workloads = [...names]
    .map((name) => {
      const workload = workloadView(card, name, byTarget.get(name) ?? [], measuredAt);
      // What is not loaded cannot work, and without a size nobody knows whether it is.
      const state = workload.bytes ? activity.get(activityKey(card.id, name))?.state : null;
      return { ...workload, activity: state ?? null };
    })
    .sort(
      (a, b) => gpuSteps(b.bytes ?? 0) - gpuSteps(a.bytes ?? 0) || compareText(a.name, b.name),
    );
  return {
    id: card.id,
    name: card.name,
    total_bytes: card.total_bytes,
    used_bytes: card.used_bytes,
    reserved_bytes: workloads.reduce((sum, workload) => sum + workload.reserved_bytes, 0),
    measured: card.measured,
    workloads,
  };
}

function workloadView(
  card: MeasuredCard,
  name: string,
  claims: readonly GpuClaim[],
  measuredAt: number,
): Omit<WorldGpuWorkload, "activity"> {
  const bytes = card.measured ? (card.workloads.get(name) ?? 0) : null;
  const uses = claims.filter((claim): claim is GpuUseClaim => claim.type === "use");
  const changes = claims.filter((claim): claim is GpuChangeClaim => claim.type === "change");
  // epic-gate writes only one per workload.
  const change = changes.find(({ state }) => state === "held") ?? changes[0];

  const isChanged = (use: GpuUseClaim): "gone" | "shrunk" | null => {
    if (bytes === null || !use.measured_bytes || change?.state === "held") return null;
    // An older measurement says nothing about what the holder saw when it claimed.
    if (measuredAt <= Date.parse(use.renewed_at)) return null;
    if (bytes === 0) return "gone";
    return bytes * 2 < use.measured_bytes ? "shrunk" : null;
  };

  // Two holders of one workload load it once, so only the largest need counts.
  const need = Math.max(0, ...uses.map((use) => use.need_bytes ?? 0));
  return {
    name,
    bytes,
    reserved_bytes: Math.max(0, need - (bytes ?? 0)),
    uses: uses
      .map((use) => ({ owner: use.owner, epic_id: use.epic_id, changed: isChanged(use) }))
      .sort(
        (a, b) =>
          compareText(a.owner, b.owner) || compareText(a.epic_id ?? "", b.epic_id ?? ""),
      ),
    change: change
      ? {
          owner: change.owner,
          epic_id: change.epic_id,
          state: change.state,
          reason: change.reason,
          note: change.note,
        }
      : null,
  };
}

/** The same order on every machine, and in epic-gate. */
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface WorkloadActivity {
  readonly state: WorldGpuWorkload["activity"];
  /** When a measurement last found it at work, on the steady clock. */
  readonly busyAt: number | null;
}
export type GpuActivity = ReadonlyMap<string, WorkloadActivity>;
export interface GpuReading {
  readonly measurement: GpuMeasurement;
  readonly activity: GpuActivity;
}

const activityKey = (card: string, workload: string) => `${card} ${workload}`;

/**
 * What each workload did in the last 60 seconds. Work that was seen counts for that long, so a pause
 * between two batches does not flicker. What could not be seen is unknown, and never idle.
 */
export function nextActivity(last: GpuReading | null, current: GpuMeasurement): GpuActivity {
  const elapsed = last ? current.steadyAt - last.measurement.steadyAt : Number.NaN;
  const before = elapsed > 0 && elapsed <= ACTIVITY_WINDOW_MS ? last : null;
  // Also of a workload that this measurement does not list, because the next one may list it again.
  const activity = new Map<string, WorkloadActivity>();
  for (const [key, { busyAt }] of last?.activity ?? []) {
    const age = busyAt === null ? Number.NaN : current.steadyAt - busyAt;
    if (age >= 0 && age <= ACTIVITY_WINDOW_MS) activity.set(key, { state: "active", busyAt });
  }
  for (const card of current.cards) {
    const earlier = before?.measurement.cards.find(({ id }) => id === card.id);
    const work =
      card.work.kind === "now"
        ? card.work.busy
        : earlier?.measured && earlier.work.kind === "counters"
          ? busyByCounters(card.work.clients, earlier.work.clients, before?.measurement.unread, elapsed)
          : new Map<string, boolean | null>();

    for (const name of card.workloads.keys()) {
      const key = activityKey(card.id, name);
      const busy = work.get(name) ?? null;
      if (busy) activity.set(key, { state: "active", busyAt: current.steadyAt });
      else if (!activity.has(key)) {
        activity.set(key, { state: busy === false ? "idle" : null, busyAt: null });
      }
    }
  }
  return activity;
}

/** Which workloads worked for a tenth of the time between two measurements, by what their clients count. */
function busyByCounters(
  clients: ReadonlyMap<string, ClientWork>,
  earlier: ReadonlyMap<string, ClientWork>,
  unreadBefore: ReadonlySet<number> | undefined,
  elapsedMs: number,
): Map<string, boolean | null> {
  const workedNs = new Map<string, number>();
  const unsure = new Set<string>();
  for (const [id, { workload, pid, engineNs, hidesWork }] of clients) {
    const before = earlier.get(id);
    // A client that was only unreadable before is not new, and what it did may be long ago.
    const from = before ? before.engineNs : unreadBefore?.has(pid) ? null : 0;
    const grown = engineNs === null || from === null ? null : engineNs - from;
    if (hidesWork || grown === null || grown < 0) unsure.add(workload);
    workedNs.set(workload, (workedNs.get(workload) ?? 0) + Math.max(0, grown ?? 0));
  }
  // What a client did just before it was closed is lost.
  for (const [id, { workload }] of earlier) if (!clients.has(id)) unsure.add(workload);

  const enough = elapsedMs * 1e6 * MIN_BUSY_SHARE;
  return new Map(
    [...workedNs].map(([name, ns]) => [name, ns >= enough ? true : unsure.has(name) ? null : false]),
  );
}

interface Meter {
  readonly options: GpuOptions;
  last: GpuReading | null;
  running: Promise<GpuReading> | null;
}

let meter: Meter | null = null;

const sameHost = (a: GpuOptions, b: GpuOptions) =>
  a.procDir === b.procDir &&
  a.drmDir === b.drmDir &&
  a.nvidiaSmi === b.nvidiaSmi &&
  a.homeDir === b.homeDir &&
  a.exec === b.exec;

/**
 * Measures at most every 5 seconds, and once at a time. While it measures, callers get the last result
 * if that is younger than 30 seconds. Otherwise they wait, as after a time in which nobody asked.
 */
async function latestReading(options: GpuOptions): Promise<GpuReading> {
  if (!meter || !sameHost(meter.options, options)) meter = { options, last: null, running: null };
  const current = meter;
  const { last } = current;

  const age = last ? (options.now ?? Date.now)() - last.measurement.at : Number.POSITIVE_INFINITY;
  // Below 0, the clock was set back, and nobody knows how old it is.
  const isYoungerThan = (ms: number) => age >= 0 && age < ms;
  if (last && isYoungerThan(MEASUREMENT_TTL_MS)) return last;

  current.running ??= measureGpus(options)
    .then((measurement) => {
      const reading = { measurement, activity: nextActivity(current.last, measurement) };
      current.last = reading;
      return reading;
    })
    .finally(() => {
      current.running = null;
    });
  if (!last || !isYoungerThan(MEASUREMENT_MAX_AGE_MS)) return current.running;
  // When it fails, the next call tries again, and the last measurement stays until it is too old.
  current.running.catch(() => {});
  return last;
}
