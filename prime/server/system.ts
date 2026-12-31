import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GpuTelemetry } from "@pelen/kit/system";
import { createNativeSystemProbe } from "@pelen/kit/system/native";
import {
  createSystemHandler,
  createSystemSampler,
  createSystemSSEHandler,
  type SystemHandler,
  type SystemProbe,
  type SystemSampler,
} from "@pelen/kit/system/server";
import { STREAM_HEARTBEAT_MS } from "../src/shared/contracts.ts";

export const AMD_PCI_VENDOR = "0x1002";

export interface AmdSysfsDeps {
  readonly drmDir?: string;
  readonly readdir?: (path: string) => Promise<string[]>;
  readonly readFile?: (path: string, encoding: "utf8") => Promise<string>;
}

/**
 * Probes AMD GPUs via Linux DRM sysfs (matched by PCI vendor 0x1002) and reads GTT memory counters
 * (`mem_info_gtt_used` / `mem_info_gtt_total`) so unified-memory APUs such as Strix Halo report
 * their full GTT pool alongside NVIDIA GPUs from `nvidia-smi`.
 *
 * Cards with missing core metrics (busy percent or GTT totals) are omitted instead of fabricating
 * zero values.
 */
export async function probeAmdSysfsGpus(deps: AmdSysfsDeps = {}): Promise<GpuTelemetry[]> {
  const drmDir = deps.drmDir ?? "/sys/class/drm";
  const listDir = deps.readdir ?? ((path: string) => readdir(path));
  const readTextFile = deps.readFile ?? ((path: string) => readFile(path, "utf8"));

  const readText = async (path: string): Promise<string | null> => {
    try {
      return (await readTextFile(path, "utf8")).trim();
    } catch {
      return null;
    }
  };

  const readCount = async (path: string): Promise<number | null> => {
    const text = await readText(path);
    if (text === null || !/^\d+$/.test(text)) return null;
    const value = Number(text);
    return Number.isSafeInteger(value) ? value : null;
  };

  const listSafe = async (path: string): Promise<string[]> => {
    try {
      return (await listDir(path)).sort();
    } catch {
      return [];
    }
  };

  const entries = await listSafe(drmDir);
  const cards = entries
    .map((name) => {
      const match = /^card(\d+)$/.exec(name);
      return match ? { name, index: Number(match[1]) } : null;
    })
    .filter((item): item is { name: string; index: number } => item !== null)
    .sort((a, b) => a.index - b.index);

  const gpus: GpuTelemetry[] = [];
  for (const card of cards) {
    const deviceDir = join(drmDir, card.name, "device");
    const vendor = (await readText(join(deviceDir, "vendor")))?.toLowerCase();
    if (vendor !== AMD_PCI_VENDOR) continue;

    const [busyPercent, gttUsed, gttTotal, temperatureC, productName] = await Promise.all([
      readCount(join(deviceDir, "gpu_busy_percent")),
      readCount(join(deviceDir, "mem_info_gtt_used")),
      readCount(join(deviceDir, "mem_info_gtt_total")),
      readHwmonTempC(join(deviceDir, "hwmon"), listSafe, readCount),
      readText(join(deviceDir, "product_name")),
    ]);

    // Unavailable telemetry must never be fabricated as zeros.
    if (busyPercent === null || gttUsed === null || gttTotal === null || gttTotal <= 0) {
      continue;
    }

    gpus.push({
      index: card.index,
      name: productName && productName.length > 0 ? productName : "AMD Radeon GPU (GTT)",
      vendor: "amd",
      utilizationPercent: Math.min(100, Math.max(0, busyPercent)),
      vramUsedBytes: gttUsed,
      vramTotalBytes: gttTotal,
      ...(temperatureC !== null ? { temperatureC } : {}),
    });
  }

  return gpus;
}

async function readHwmonTempC(
  hwmonDir: string,
  listSafe: (path: string) => Promise<string[]>,
  readCount: (path: string) => Promise<number | null>,
): Promise<number | null> {
  const dirs = (await listSafe(hwmonDir)).filter((name) => /^hwmon\d+$/.test(name));
  for (const dir of dirs) {
    const millidegrees = await readCount(join(hwmonDir, dir, "temp1_input"));
    if (millidegrees !== null) return millidegrees / 1000;
  }
  return null;
}

export interface PrimeSystemProbeOptions extends AmdSysfsDeps {
  readonly baseProbe?: SystemProbe;
}

/**
 * Wraps `@pelen/kit/system/native`'s probe and augments/replaces `"amd"` GPU readings with
 * Linux sysfs GTT telemetry while preserving NVIDIA (`nvidia-smi`) entries untouched.
 */
export function createPrimeSystemProbe(options: PrimeSystemProbeOptions = {}): SystemProbe {
  const baseProbe = options.baseProbe ?? createNativeSystemProbe();
  return {
    async sample(sampleOptions) {
      const enableGpu = sampleOptions?.enableGpu ?? true;
      const [snapshot, amdGpus] = await Promise.all([
        baseProbe.sample(sampleOptions),
        enableGpu ? probeAmdSysfsGpus(options) : Promise.resolve([]),
      ]);

      if (amdGpus.length === 0) return snapshot;

      const nonAmdGpus = snapshot.gpus.filter((gpu) => gpu.vendor !== "amd");
      return {
        ...snapshot,
        gpus: [...nonAmdGpus, ...amdGpus],
      };
    },
  };
}

export interface PrimeSystemService {
  readonly sampler: SystemSampler;
  readonly handler: SystemHandler;
  readonly sseHandler: SystemHandler;
}

export function createPrimeSystemService(
  options: PrimeSystemProbeOptions & {
    readonly minIntervalMs?: number;
    readonly streamIntervalMs?: number;
    readonly heartbeatMs?: number;
  } = {},
): PrimeSystemService {
  const probe = createPrimeSystemProbe(options);
  const sampler = createSystemSampler({
    probe,
    minIntervalMs: options.minIntervalMs ?? 1_000,
  });
  const handler = createSystemHandler({ sampler });
  const sseHandler = createSystemSSEHandler({
    sampler,
    intervalMs: options.streamIntervalMs ?? 2_000,
    heartbeatMs: options.heartbeatMs ?? STREAM_HEARTBEAT_MS,
  });
  return { sampler, handler, sseHandler };
}
