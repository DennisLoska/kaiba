import { expect, test } from "bun:test";
import type { SystemSnapshot } from "@pelen/kit/system";
import { hostReadings } from "../../../src/client/resources/readings.ts";

const GIB = 1024 ** 3;
const host: SystemSnapshot = {
  timestamp: 0,
  platform: "linux",
  uptimeSec: 1,
  cpu: { usagePercent: 37, cores: [30, 44], loadAvg: [2.4, 2.1, 1.8], temperatureC: 61, model: "Example CPU" },
  memory: {
    ...{ totalBytes: 128 * GIB, usedBytes: 80 * GIB, freeBytes: 16 * GIB, cachedBytes: 32 * GIB },
    ...{ swapTotalBytes: 8 * GIB, swapUsedBytes: 2 * GIB },
  },
  gpus: [
    {
      ...{ index: 0, name: "Example GPU", vendor: "nvidia", utilizationPercent: 94 },
      ...{ vramUsedBytes: 12 * GIB, vramTotalBytes: 32 * GIB, temperatureC: 70, powerWatts: 21.4, powerLimitWatts: 600, fanPercent: 30 },
    },
  ],
  disks: [
    {
      ...{ mount: "/", fsType: "btrfs", totalBytes: 2000 * GIB, usedBytes: 1400 * GIB, availableBytes: 600 * GIB },
      ...{ readBytesPerSec: 5_000_000, writeBytesPerSec: 0, iops: 12.4 },
    },
  ],
};

test("every number of the host is in its words", () => {
  const { cpu, ram, gpu, disk } = hostReadings(host);
  expect(cpu[0]).toMatchObject({ percent: 37, facts: [expect.stringContaining("61"), "Load avg 2.40 2.10 1.80", "2 cores", "Example CPU"] });
  expect(ram[0]).toMatchObject({ percent: 62.5, soft: 25 });
  expect(ram[0]?.facts.join(", ")).toBe("80.0 GiB of 128.0 GiB, 32.0 GiB cached, 16.0 GiB free, Swap 2.0 GiB of 8.0 GiB");
  expect(gpu[0]).toMatchObject({ hint: "Example GPU", percent: 94 });
  expect(gpu[0]?.facts.slice(1)).toEqual(["VRAM 12.0 GiB of 32.0 GiB", "21 of 600 W", "Fan 30%"]);
  expect(disk[0]).toMatchObject({ hint: "/", percent: 70 });
  expect(disk[0]?.facts.slice(1)).toEqual(["btrfs", expect.stringMatching(/^Read \d/), expect.stringMatching(/^Write 0/), "12 IOPS"]);
});

test("what the host does not report is left out, and is no zero", () => {
  const { gpu, disk, cpu, ram } = hostReadings({
    ...host,
    cpu: { usagePercent: 1, cores: [1], loadAvg: [0, 0, 0] },
    memory: { ...host.memory, swapTotalBytes: 0, swapUsedBytes: 0 },
    gpus: [{ index: 0, name: "Bare", vendor: "amd", utilizationPercent: 0, vramUsedBytes: 0, vramTotalBytes: 0 }],
    disks: [{ mount: "/", totalBytes: 0, usedBytes: 0, availableBytes: 0 }],
  });
  expect(cpu[0]?.facts).toEqual(["Load avg 0.00 0.00 0.00", "1 cores"]);
  expect(ram[0]?.facts.join()).not.toContain("Swap");
  expect(gpu[0]?.facts).toHaveLength(1);
  expect(disk[0]?.facts).toHaveLength(1);
  expect(disk[0]?.percent).toBe(0);
});
