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
  type GpuMeasurement,
  type GpuOptions,
  type MeasuredCard,
  measureGpus,
} from "./gpu-measure.ts";

export { type GpuOptions, measureGpus, workloadName } from "./gpu-measure.ts";

const MEASUREMENT_TTL_MS = 5_000;
/** From this age on, a measurement is not shown as the current one any more. */
const MEASUREMENT_MAX_AGE_MS = 30_000;
/** Smaller workloads are not worth a row, and smaller movements are not worth a message. */
const STEP_BYTES = 256 * 1024 ** 2;

export const gpuSteps = (bytes: number): number => Math.floor(bytes / STEP_BYTES + 0.5);

/** The cards of this host, what holds their memory, and who has a claim on it. */
export async function readGpus(options: GpuOptions): Promise<WorldGpu[] | null> {
  const [measurement, claims] = await Promise.all([
    latestMeasurement(options),
    readGpuClaims(options.gpuDir),
  ]);
  return gpuView(measurement, claims, new Date((options.now ?? Date.now)()).toISOString());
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
  measurement: GpuMeasurement,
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
      gpu: cardView(card, live.get(card.id) ?? [], measurement.at),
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
});

function cardView(card: MeasuredCard, claims: readonly GpuClaim[], measuredAt: number): WorldGpu {
  const byTarget = Map.groupBy(claims, (claim) => claim.target);
  const names = new Set(byTarget.keys());
  if (card.measured) {
    for (const [name, bytes] of card.workloads) if (bytes >= STEP_BYTES) names.add(name);
  }
  const workloads = [...names]
    .map((name) => workloadView(card, name, byTarget.get(name) ?? [], measuredAt))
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
): WorldGpuWorkload {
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

interface Meter {
  readonly options: GpuOptions;
  last: GpuMeasurement | null;
  running: Promise<GpuMeasurement> | null;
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
async function latestMeasurement(options: GpuOptions): Promise<GpuMeasurement> {
  if (!meter || !sameHost(meter.options, options)) meter = { options, last: null, running: null };
  const current = meter;
  const { last } = current;

  const age = last ? (options.now ?? Date.now)() - last.at : Number.POSITIVE_INFINITY;
  // Below 0, the clock was set back, and nobody knows how old it is.
  const isYoungerThan = (ms: number) => age >= 0 && age < ms;
  if (last && isYoungerThan(MEASUREMENT_TTL_MS)) return last;

  current.running ??= measureGpus(options)
    .then((measurement) => {
      current.last = measurement;
      return measurement;
    })
    .finally(() => {
      current.running = null;
    });
  if (!last || !isYoungerThan(MEASUREMENT_MAX_AGE_MS)) return current.running;
  // When it fails, the next call tries again, and the last measurement stays until it is too old.
  current.running.catch(() => {});
  return last;
}
