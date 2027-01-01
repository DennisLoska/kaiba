import { formatBytesPerSec, formatGib, formatPercent, formatTempC, type SystemSnapshot } from "@pelen/kit/system";

/** One meter of the host, and all of its numbers in words. */
export interface HostReading {
  name: string;
  /** Tells readings of the same name apart. */
  hint?: string;
  /** How much of it is used, from 0 to 100. */
  percent: number;
  /** What is taken, but can be given back. It is a lighter part of the meter. */
  soft?: number;
  /** Says what the meter is about. */
  label: string;
  facts: string[];
}
export type HostTile = "cpu" | "ram" | "gpu" | "disk";

const share = (part: number, whole: number) => (whole > 0 ? Math.min(100, (part / whole) * 100) : 0);
const facts = (...all: (string | false | undefined)[]) => all.filter((fact) => typeof fact === "string" && fact !== "") as string[];
const of = (used: number, total: number) => `${formatGib(used)} of ${formatGib(total)}`;

/** What the cards of @pelen/kit show as numbers, without their graphs. */
export function hostReadings({ cpu, memory, gpus, disks }: SystemSnapshot): Record<HostTile, HostReading[]> {
  return {
    cpu: [
      {
        name: "CPU",
        percent: cpu.usagePercent,
        label: "CPU load",
        facts: facts(
          cpu.temperatureC !== undefined && formatTempC(cpu.temperatureC),
          `Load avg ${cpu.loadAvg.map((load) => load.toFixed(2)).join(" ")}`,
          `${cpu.cores.length} cores`,
          cpu.model,
        ),
      },
    ],
    ram: [
      {
        name: "Memory",
        percent: share(memory.usedBytes, memory.totalBytes),
        soft: share(memory.cachedBytes, memory.totalBytes),
        label: "Used memory",
        facts: facts(
          of(memory.usedBytes, memory.totalBytes),
          `${formatGib(memory.cachedBytes)} cached`,
          `${formatGib(memory.freeBytes)} free`,
          memory.swapTotalBytes > 0 && `Swap ${of(memory.swapUsedBytes, memory.swapTotalBytes)}`,
        ),
      },
    ],
    gpu: gpus.map((gpu) => ({
      name: "GPU",
      hint: gpu.name,
      percent: gpu.utilizationPercent,
      label: `Load of ${gpu.name}`,
      facts: facts(
        gpu.temperatureC !== undefined && formatTempC(gpu.temperatureC),
        `VRAM ${of(gpu.vramUsedBytes, gpu.vramTotalBytes)}`,
        gpu.powerWatts !== undefined &&
          `${Math.round(gpu.powerWatts)}${gpu.powerLimitWatts === undefined ? "" : ` of ${Math.round(gpu.powerLimitWatts)}`} W`,
        gpu.fanPercent !== undefined && `Fan ${formatPercent(gpu.fanPercent, 0)}`,
      ),
    })),
    disk: disks.map((disk) => ({
      name: "Storage",
      hint: disk.mount,
      percent: share(disk.usedBytes, disk.totalBytes),
      label: `Used storage of ${disk.mount}`,
      facts: facts(
        of(disk.usedBytes, disk.totalBytes),
        disk.fsType,
        disk.readBytesPerSec !== undefined && `Read ${formatBytesPerSec(disk.readBytesPerSec)}`,
        disk.writeBytesPerSec !== undefined && `Write ${formatBytesPerSec(disk.writeBytesPerSec)}`,
        disk.iops !== undefined && `${Math.round(disk.iops)} IOPS`,
      ),
    })),
  };
}
