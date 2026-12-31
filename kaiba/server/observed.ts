import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { OBSERVED_CLASSES, type WorldObserved } from "../src/shared/contracts.ts";

export { OBSERVED_CLASSES };

const MAX_OBSERVED_NAME_LENGTH = 100;
const MAX_OBSERVED_NAMES = 20;
const OBSERVED_CACHE_TTL_MS = 5_000;

export interface ReadObservedOptions {
  readonly procDir?: string;
  readonly now?: () => number;
}

interface ObservedCache {
  readonly procDir: string;
  readonly at: number;
  readonly entries: readonly WorldObserved[];
}

interface InFlightObserved {
  readonly procDir: string;
  readonly promise: Promise<readonly WorldObserved[]>;
}

let observedCache: ObservedCache | null = null;
let inFlightObserved: InFlightObserved | null = null;

function normalizeObservedNames(rawNames: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const raw of rawNames) {
    const name = raw.trim().slice(0, MAX_OBSERVED_NAME_LENGTH);
    if (name.length > 0) unique.add(name);
  }
  return [...unique].sort().slice(0, MAX_OBSERVED_NAMES);
}

export async function listProcPids(procDir: string): Promise<string[] | null> {
  try {
    const entries = await readdir(procDir);
    return entries.filter((entry) => /^\d+$/.test(entry));
  } catch {
    return null;
  }
}

async function readProcArgv(procDir: string, pid: string): Promise<string[] | null> {
  try {
    const raw = await readFile(join(procDir, pid, "cmdline"), "utf8");
    if (raw.length === 0) return [];
    const trimmed = raw.endsWith("\0") ? raw.slice(0, -1) : raw;
    return trimmed.length === 0 ? [] : trimmed.split("\0");
  } catch {
    return null;
  }
}

export async function probeEmulators(procDir = "/proc"): Promise<string[] | null> {
  const pids = await listProcPids(procDir);
  if (pids === null) return null;

  const names: string[] = [];
  for (const pid of pids) {
    const argv = await readProcArgv(procDir, pid);
    const exe = argv?.[0];
    if (!exe) continue;
    if (!basename(exe).startsWith("qemu-system-") || !exe.includes("/emulator/")) continue;

    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === "-avd" && i + 1 < argv.length) {
        const avd = argv[i + 1];
        if (avd) names.push(avd);
        break;
      }
      if (arg?.startsWith("-avd=")) {
        const avd = arg.slice("-avd=".length);
        if (avd) names.push(avd);
        break;
      }
    }
  }

  return normalizeObservedNames(names);
}

function cloneObserved(entries: readonly WorldObserved[]): WorldObserved[] {
  return entries.map((entry) => ({
    class: entry.class,
    names: entry.names === null ? null : [...entry.names],
  }));
}

export async function readObservedUsage(
  options: ReadObservedOptions = {},
): Promise<WorldObserved[]> {
  const procDir = options.procDir ?? "/proc";
  const nowMs = (options.now ?? Date.now)();

  if (
    observedCache !== null &&
    observedCache.procDir === procDir &&
    nowMs >= observedCache.at &&
    nowMs - observedCache.at < OBSERVED_CACHE_TTL_MS
  ) {
    return cloneObserved(observedCache.entries);
  }

  if (inFlightObserved !== null && inFlightObserved.procDir === procDir) {
    return cloneObserved(await inFlightObserved.promise);
  }

  const probePromise = (async (): Promise<readonly WorldObserved[]> => {
    const entries: WorldObserved[] = [
      { class: "emulators", names: await probeEmulators(procDir) },
    ];
    observedCache = { procDir, at: nowMs, entries };
    return entries;
  })();

  const flight: InFlightObserved = { procDir, promise: probePromise };
  inFlightObserved = flight;
  try {
    return cloneObserved(await probePromise);
  } finally {
    if (inFlightObserved === flight) inFlightObserved = null;
  }
}
