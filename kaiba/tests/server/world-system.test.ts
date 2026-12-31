import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { SystemSnapshot } from "@pelen/kit/system";
import { parse, worldSnapshotSchema } from "../../src/shared/schemas.ts";
import { loadConfig } from "../../server/config.ts";
import { createKaibaSystemProbe, probeAmdSysfsGpus } from "../../server/system.ts";
import { readWorldSnapshot, worldStateKey } from "../../server/world.ts";
import { FIXTURES } from "../fixtures.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-world-sys-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("world telemetry snapshot", () => {
  test("reads synthetic agent-world leases, orphan locks, emu-pool (truncating >100-char owner + dead PID), capacities, and quota-ledger.tsv", async () => {
    const root = await makeTempDir();
    const leasesDir = join(root, "agent-world", "leases");
    const emuPoolDir = join(root, "emu-pool");
    await cp(join(FIXTURES, "agent-world", "leases"), leasesDir, { recursive: true });
    await cp(join(FIXTURES, "emu-pool"), emuPoolDir, { recursive: true });

    // Add an orphan lock dir without lease.json: counts in capacity, omitted from leases.
    await mkdir(join(leasesDir, "heavy-tmp-db__1.lock"), { recursive: true });
    // A repository name can contain the separator of the directory name.
    await mkdir(join(leasesDir, "repo-migration__example%2Fmy__app__0.lock"));
    for (const invalid of ["emulators__x", "emulators__a__0", "repo-release__0", "repo-release__%zz__0"]) {
      await mkdir(join(leasesDir, `${invalid}.lock`));
    }

    // Add an emu-pool lease with a >100-char worktree basename (live) and another with a dead PID (stale).
    const veryLongDirName = "a".repeat(140);
    await mkdir(join(emuPoolDir, "leases", "slot-2.lock"), { recursive: true });
    await writeFile(
      join(emuPoolDir, "leases", "slot-2.lock", "lease.json"),
      JSON.stringify({
        slot: 2,
        worktree: `/srv/worktrees/${veryLongDirName}`,
        holderPid: 4242,
        acquiredAt: "2026-01-05T11:05:00.000Z",
        lastHeartbeatAt: "2026-01-05T11:10:00.000Z",
        ttlMs: 30 * 60 * 1000,
      }),
    );

    await mkdir(join(emuPoolDir, "leases", "slot-3.lock"), { recursive: true });
    await writeFile(
      join(emuPoolDir, "leases", "slot-3.lock", "lease.json"),
      JSON.stringify({
        slot: 3,
        worktree: "/srv/worktrees/dead-emu",
        holderPid: 99999,
        acquiredAt: "2026-01-05T11:05:00.000Z",
        lastHeartbeatAt: "2026-01-05T11:10:00.000Z",
        ttlMs: 30 * 60 * 1000,
      }),
    );

    // Two quota ledgers with overlapping pool: latest retry_after must win.
    const ledgerA = join(root, "host-a", "quota-ledger.tsv");
    const ledgerB = join(root, "host-b", "quota-ledger.tsv");
    await mkdir(join(root, "host-a"));
    await mkdir(join(root, "host-b"));
    await writeFile(
      ledgerA,
      [
        "pool\tprovider\texhausted_at\tretry_after\tsource_role\tnote",
        "example-large\texample\t2026-01-05T10:00:00.000Z\t2026-01-05T12:00:00.000Z\timplementer\told note",
        "example-small\texample\t2026-01-05T05:45:00.000Z\t2026-01-05T10:45:00.000Z\tscout\tUsage limit reached",
      ].join("\n") + "\n",
    );
    await writeFile(
      ledgerB,
      [
        "example-large\texample\t2026-01-05T10:30:00.000Z\t2026-01-05T15:30:00.000Z\treviewer-a\tNewer limit",
      ].join("\n") + "\n",
    );

    const snapshot = await readWorldSnapshot({
      leasesDir,
      emuPoolDir,
      capacities: {
        emulators: 4,
        "heavy-tmp-db": 3,
        "repo-release": 1,
        "repo-migration": 1,
      },
      quotaLedgerPaths: [ledgerA, ledgerB],
      now: () => Date.parse("2026-01-05T11:15:00.000Z"),
      isPidAlive: (pid) => pid === 4242,
      checkPostgres: async () => "unknown",
      readTmpUsage: async () => null,
      readEmulators: async () => [
        { name: "example-avd", serial: "emulator-5554", started_at: "2026-01-05T11:06:00.000Z" },
      ],
      readGpus: async () => [],
    });

    // Must validate cleanly against frozen WorldSnapshot schema!
    parse(worldSnapshotSchema, snapshot);

    // Unavailable readings stay null / "unknown", never fake zeros.
    expect(snapshot.tmp).toBeNull();
    expect(snapshot.postgres).toBe("unknown");

    // Truncated emu-pool owner <= 100 chars.
    const longLease = snapshot.leases.find((l) => l.source === "emu-pool" && l.slot === 2);
    expect(longLease?.owner.length).toBe(100);
    expect(longLease?.stale).toBe(false);

    // Dead PID emu-pool lease is stale and does NOT count toward used emulators.
    const deadLease = snapshot.leases.find((l) => l.source === "emu-pool" && l.slot === 3);
    expect(deadLease?.stale).toBe(true);

    // Capacity checks:
    // - emulators: slot-0 (stale agent-world STILL counts!) + slot-1 (live) + slot-2 (live) = 3 used (slot-3 dead is stale, excluded); total 4
    // - heavy-tmp-db: admitted by size, so it has no count
    // - repo-migration:example/my__app: slot-0 (orphan) = 1 used; total 1
    // - repo-release:example/app: slot-0 = 1 used; total 1
    expect(snapshot.capacity).toEqual([
      { class: "emulators", used: 3, total: 4 },
      { class: "repo-migration:example/my__app", used: 1, total: 1 },
      { class: "repo-release:example/app", used: 1, total: 1 },
    ]);

    expect(snapshot.observed).toEqual([
      {
        class: "emulators",
        devices: [
          {
            name: "example-avd",
            serial: "emulator-5554",
            started_at: "2026-01-05T11:06:00.000Z",
            holder: { owner: "example-mobile", epic_id: null, source: "emu-pool" },
            unheld: null,
          },
        ],
      },
    ]);
    expect(snapshot.gpus).toEqual([]);

    // Quota dedup (latest retry_after wins) & exhausted/recovered classification.
    expect(snapshot.quota).toEqual([
      {
        pool: "example-large",
        provider: "example",
        exhausted_at: "2026-01-05T10:30:00.000Z",
        retry_after: "2026-01-05T15:30:00.000Z",
        note: "Newer limit",
        state: "exhausted",
      },
      {
        pool: "example-small",
        provider: "example",
        exhausted_at: "2026-01-05T05:45:00.000Z",
        retry_after: "2026-01-05T10:45:00.000Z",
        note: "Usage limit reached",
        state: "recovered",
      },
    ]);
  });
});

describe("temp space and leases", () => {
  const GIB = 1024 ** 3;
  const tmpUsage = { total_bytes: 64 * GIB + 3, used_bytes: 8 * GIB, used_percent: 12.5 };

  async function snapshotOf(
    leases: Record<string, unknown>,
    more: Partial<Parameters<typeof readWorldSnapshot>[0]> = {},
  ) {
    const root = await makeTempDir();
    for (const [dir, lease] of Object.entries(leases)) {
      await mkdir(join(root, "leases", dir), { recursive: true });
      if (lease !== null) {
        await writeFile(join(root, "leases", dir, "lease.json"), JSON.stringify(lease));
      }
    }
    return readWorldSnapshot({
      leasesDir: join(root, "leases"),
      emuPoolDir: null,
      quotaLedgerPaths: [],
      procDir: join(root, "proc"),
      now: () => Date.parse("2026-01-05T11:15:00.000Z"),
      checkPostgres: async () => "unknown",
      readTmpUsage: async () => tmpUsage,
      readEmulators: async () => [],
      readGpus: async () => [],
      ...more,
    });
  }
  const lease = (leaseClass: string, slot: number, more: Record<string, unknown> = {}) => ({
    v: 1,
    class: leaseClass,
    scope: null,
    slot,
    owner: "child:43",
    epic_id: null,
    pid: null,
    acquired_at: "2026-01-05T11:00:00.000Z",
    renewed_at: "2026-01-05T11:00:00.000Z",
    expires_at: "2026-01-05T11:30:00.000Z",
    ...more,
  });

  test("reserves what live, stale, old and broken leases need, below 80% of the file system", async () => {
    const snapshot = await snapshotOf({
      "heavy-tmp-db__0.lock": lease("heavy-tmp-db", 0, { need_bytes: 5 * GIB }),
      // Stale, but nobody has reaped it yet.
      "heavy-tmp-db__1.lock": lease("heavy-tmp-db", 1, {
        need_bytes: GIB,
        expires_at: "2026-01-05T11:01:00.000Z",
      }),
      // Written by an older version.
      "heavy-tmp-db__2.lock": lease("heavy-tmp-db", 2),
      "heavy-tmp-db__3.lock": null,
      "heavy-tmp-db__4.lock": lease("heavy-tmp-db", 4, { need_bytes: 0 }),
      "emulators__0.lock": null,
    });
    expect(snapshot.tmp).toEqual({
      ...tmpUsage,
      // 80% of 64 GiB and 3 bytes, rounded down.
      limit_bytes: 54_975_581_391,
      reserved_bytes: (5 + 1 + 2 + 2 + 2) * GIB,
    });
    expect(snapshot.leases.map(({ need_bytes }) => need_bytes)).toEqual([5 * GIB, GIB, 2 * GIB]);
    expect(snapshot.capacity).toEqual([{ class: "emulators", used: 1, total: 3 }]);
  });

  test("reserves nothing without a lease, and says nothing about a file system it cannot read", async () => {
    expect((await snapshotOf({})).tmp).toMatchObject({ reserved_bytes: 0 });
    const lost = await snapshotOf(
      { "heavy-tmp-db__0.lock": lease("heavy-tmp-db", 0) },
      { readTmpUsage: async () => null },
    );
    expect(lost.tmp).toBeNull();
  });

  test("measures tmpPath, else AGENT_WORLD_TMP_PATH, else /tmp", async () => {
    const missing = join(await makeTempDir(), "missing");
    const measure = async (tmpPath: string | undefined, fromEnv: string | undefined) =>
      (
        await snapshotOf(
          {},
          { readTmpUsage: undefined, tmpPath, env: { AGENT_WORLD_TMP_PATH: fromEnv } },
        )
      ).tmp;
    expect(await measure(missing, "/tmp")).toBeNull();
    expect(await measure(undefined, missing)).toBeNull();
    expect(await measure("/tmp", missing)).not.toBeNull();
    expect(await measure(undefined, " ")).not.toBeNull();
    expect(await measure(undefined, undefined)).not.toBeNull();
  });

  test("a lease names its device, whichever source it is from, and only an emulator has one", async () => {
    const emuPoolDir = await makeTempDir();
    const pool = [
      { serial: "emulator-5560", port: 5554 },
      { port: 5562 },
      { serial: "10.0.0.7:5555", port: 5564 },
      { port: "5566" },
      { serial: null, port: 99 },
    ];
    for (const [slot, fields] of pool.entries()) {
      const dir = join(emuPoolDir, "leases", `slot-${slot}.lock`);
      await mkdir(dir, { recursive: true });
      await writeFile(
        join(dir, "lease.json"),
        JSON.stringify({ slot, acquiredAt: "2026-01-05T11:05:00.000Z", ...fields }),
      );
    }
    const { leases } = await snapshotOf(
      {
        "emulators__0.lock": lease("emulators", 0, { device: "emulator-5554" }),
        "emulators__1.lock": lease("emulators", 1),
        "heavy-tmp-db__0.lock": lease("heavy-tmp-db", 0, { device: "emulator-5554" }),
      },
      { emuPoolDir },
    );
    const devices = (source: string) =>
      leases.filter((item) => item.source === source).map(({ device }) => device);
    expect(devices("agent-world")).toEqual(["emulator-5554", null, null]);
    expect(devices("emu-pool")).toEqual(["emulator-5560", "emulator-5562", null, null, null]);
    expect(leases.filter(({ need_bytes }) => need_bytes !== null)).toHaveLength(1);
  });

  test("the match follows the clock while the probe is cached", async () => {
    let time = Date.parse("2026-01-05T11:29:59.000Z");
    const read = () =>
      snapshotOf(
        { "emulators__0.lock": lease("emulators", 0, { device: "emulator-5554" }) },
        {
          now: () => time,
          readEmulators: async () => [
            { name: "a", serial: "emulator-5554", started_at: "2026-01-05T11:00:01.000Z" },
          ],
        },
      );
    expect((await read()).observed[0]?.devices?.[0]).toMatchObject({ unheld: null });
    time += 1_000;
    expect((await read()).observed[0]?.devices?.[0]).toMatchObject({ holder: null, unheld: "expired" });
  });

  test("an unavailable probe stays null", async () => {
    const { observed } = await snapshotOf({}, { readEmulators: async () => null });
    expect(observed).toEqual([{ class: "emulators", devices: null }]);
  });
});

describe("Strix Halo AMD sysfs GTT GPU probe", () => {
  test("detects AMD card by PCI vendor 0x1002, reports GTT memory alongside NVIDIA GPU, and omits incomplete cards", async () => {
    const root = await makeTempDir();
    const drmDir = join(root, "drm");

    // card0: NVIDIA (0x10de) -> ignored by AMD sysfs probe.
    await mkdir(join(drmDir, "card0", "device"), { recursive: true });
    await writeFile(join(drmDir, "card0", "device", "vendor"), "0x10de\n");

    // card1: AMD Strix Halo (0x1002) -> GTT metrics + hwmon temp.
    await mkdir(join(drmDir, "card1", "device", "hwmon", "hwmon1"), { recursive: true });
    await writeFile(join(drmDir, "card1", "device", "vendor"), "0x1002\n");
    await writeFile(join(drmDir, "card1", "device", "gpu_busy_percent"), "62\n");
    await writeFile(join(drmDir, "card1", "device", "mem_info_gtt_used"), "42949672960\n");
    await writeFile(join(drmDir, "card1", "device", "mem_info_gtt_total"), "115964116992\n");
    await writeFile(join(drmDir, "card1", "device", "hwmon", "hwmon1", "temp1_input"), "58500\n");

    // card2: AMD with missing GTT total -> must be omitted, never fake zeros.
    await mkdir(join(drmDir, "card2", "device"), { recursive: true });
    await writeFile(join(drmDir, "card2", "device", "vendor"), "0x1002\n");
    await writeFile(join(drmDir, "card2", "device", "gpu_busy_percent"), "10\n");

    const amdGpus = await probeAmdSysfsGpus({ drmDir });
    expect(amdGpus).toEqual([
      {
        index: 1,
        name: "AMD Radeon GPU (GTT)",
        vendor: "amd",
        utilizationPercent: 62,
        vramUsedBytes: 42949672960,
        vramTotalBytes: 115964116992,
        temperatureC: 58.5,
      },
    ]);

    const baseSnapshot: SystemSnapshot = {
      timestamp: 1_767_611_700_000,
      platform: "linux",
      uptimeSec: 1000,
      cpu: { usagePercent: 20, cores: [20], loadAvg: [1, 1, 1] },
      memory: {
        totalBytes: 128 * 1024 ** 3,
        usedBytes: 64 * 1024 ** 3,
        freeBytes: 64 * 1024 ** 3,
        cachedBytes: 0,
        swapTotalBytes: 0,
        swapUsedBytes: 0,
      },
      gpus: [
        {
          index: 0,
          name: "NVIDIA RTX 5090",
          vendor: "nvidia",
          utilizationPercent: 30,
          vramUsedBytes: 10 * 1024 ** 3,
          vramTotalBytes: 32 * 1024 ** 3,
        },
        {
          index: 1,
          name: "rocm-vram-fallback",
          vendor: "amd",
          utilizationPercent: 5,
          vramUsedBytes: 512 * 1024 ** 2,
          vramTotalBytes: 2 * 1024 ** 3,
        },
      ],
      disks: [],
    };

    const probe = createKaibaSystemProbe({
      baseProbe: { sample: async () => baseSnapshot },
      drmDir,
    });
    const combined = await probe.sample();
    expect(combined.gpus.map((g) => [g.vendor, g.vramTotalBytes])).toEqual([
      ["nvidia", 32 * 1024 ** 3],
      ["amd", 115964116992],
    ]);
  });
});

describe("deploy-local.sh dry-run render", () => {
  test("renders a valid systemd unit with no placeholders, no NoNewPrivileges, and loopback binding", async () => {
    const root = await makeTempDir();
    const outFile = join(root, "kaiba-render.service");
    const scriptPath = resolve(import.meta.dirname, "../../scripts/deploy-local.sh");

    const proc = Bun.spawnSync(["bash", scriptPath, "--render", outFile], {
      env: {
        ...process.env,
        KAIBA_TAILNET_HOST: "flux.example.ts.net",
        KAIBA_TAILNET_IP: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);

    const rendered = await readFile(outFile, "utf8");
    expect(rendered).toContain("Type=exec");
    expect(rendered).toContain('Environment="KAIBA_HOST=127.0.0.1"');
    expect(rendered).toContain('Environment="KAIBA_PORT=3030"');
    expect(rendered).toContain('Environment="KAIBA_TAILNET_HOST=flux.example.ts.net"');
    expect(rendered).toContain("EnvironmentFile=-%h/.config/kaiba/kaiba.env");
    expect(rendered).not.toMatch(/^[^#]*\{\{/m);
    expect(rendered).not.toMatch(/^[^#]*NoNewPrivileges/m);
  });

  test("rejects non-loopback KAIBA_HOST in --render", async () => {
    const root = await makeTempDir();
    const outFile = join(root, "bad-host.service");
    const scriptPath = resolve(import.meta.dirname, "../../scripts/deploy-local.sh");

    const proc = Bun.spawnSync(["bash", scriptPath, "--render", outFile], {
      env: {
        ...process.env,
        KAIBA_HOST: "0.0.0.0",
        KAIBA_TAILNET_HOST: "flux.example.ts.net",
        KAIBA_TAILNET_IP: "",
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).not.toBe(0);
  });
});

describe("loadConfig quota ledger and GPU env handling", () => {
  test("treats unset KAIBA_QUOTA_LEDGERS as null (auto-discover) and empty string as [] (disabled)", () => {
    expect(loadConfig({}).quotaLedgerPaths).toBeNull();
    expect(loadConfig({ KAIBA_QUOTA_LEDGERS: "" }).quotaLedgerPaths).toEqual([]);
    expect(loadConfig({ KAIBA_QUOTA_LEDGERS: "  " }).quotaLedgerPaths).toEqual([]);
    expect(loadConfig({ KAIBA_QUOTA_LEDGERS: "/a/q.tsv:/b/q.tsv" }).quotaLedgerPaths).toEqual([
      "/a/q.tsv",
      "/b/q.tsv",
    ]);
  });

  test("defaults emulators capacity to 3 and honors AGENT_WORLD_CAP_EMULATORS", () => {
    expect(loadConfig({}).capacities.emulators).toBe(3);
    expect(loadConfig({ AGENT_WORLD_CAP_EMULATORS: "4" }).capacities.emulators).toBe(4);
  });

  test("defaults gpuDir under agent-world/gpu and honors KAIBA_GPU_DIR", () => {
    expect(loadConfig({ XDG_STATE_HOME: "/tmp/state" }).gpuDir).toBe("/tmp/state/agent-world/gpu");
    expect(loadConfig({ KAIBA_GPU_DIR: "/tmp/custom-gpu" }).gpuDir).toBe("/tmp/custom-gpu");
  });

  test("defaults nvidiaSmi to nvidia-smi on real /proc, null with custom KAIBA_PROC_DIR, and honors KAIBA_NVIDIA_SMI", () => {
    expect(loadConfig({}).nvidiaSmi).toBe("nvidia-smi");
    expect(loadConfig({ KAIBA_PROC_DIR: "/tmp/custom-proc" }).nvidiaSmi).toBeNull();
    expect(
      loadConfig({ KAIBA_PROC_DIR: "/tmp/custom-proc", KAIBA_NVIDIA_SMI: "/bin/false" }).nvidiaSmi,
    ).toBe("/bin/false");
  });

  test("defaults procDir to /proc and honors KAIBA_PROC_DIR", () => {
    expect(loadConfig({}).procDir).toBe("/proc");
    expect(loadConfig({ KAIBA_PROC_DIR: "/tmp/custom-proc" }).procDir).toBe("/tmp/custom-proc");
  });
});

describe("readWorldSnapshot procDir, drmDir, and gpuDir isolation", () => {
  test("passes procDir, drmDir, gpuDir, and nvidiaSmi: null instead of reading host /proc, /sys/class/drm, or nvidia-smi", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    const gpuDir = join(root, "gpu");
    await mkdir(join(procDir, "701"), { recursive: true });
    await mkdir(drmDir, { recursive: true });
    await mkdir(gpuDir, { recursive: true });
    await writeFile(
      join(procDir, "701", "cmdline"),
      ["/opt/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64", "-avd", "fixture_avd"].join(
        "\0",
      ) + "\0",
    );
    await writeFile(join(procDir, "701", "stat"), "701 (codex) S 1 701 701 0 -1 0\n");

    const snapshot = await readWorldSnapshot({
      leasesDir: join(root, "leases"),
      gpuDir,
      emuPoolDir: null,
      quotaLedgerPaths: [],
      procDir,
      drmDir,
      nvidiaSmi: null,
      now: () => Date.parse("2026-01-05T11:15:00.000Z"),
      checkPostgres: async () => "unknown",
      readTmpUsage: async () => null,
    });

    expect(snapshot.observed).toEqual([
      {
        class: "emulators",
        devices: [
          { name: "fixture_avd", serial: null, started_at: null, holder: null, unheld: "no-lease" },
        ],
      },
    ]);
    expect(snapshot.gpus).toEqual([]);
    expect(snapshot.agents).toEqual([
      { provider: "antigravity", running: 0 },
      { provider: "claudeAgent", running: 0 },
      { provider: "codex", running: 1 },
      { provider: "opencode", running: 0 },
    ]);
  });
});

describe("worldStateKey reflects observed and GPU changes", () => {
  const mib = 1024 * 1024;
  const gib = 1024 * mib;

  test("changes when an emulator appears", async () => {
    const root = await makeTempDir();
    const base = {
      leasesDir: join(root, "leases"),
      emuPoolDir: null,
      quotaLedgerPaths: [],
      now: () => Date.parse("2026-01-05T11:15:00.000Z"),
      checkPostgres: async () => "unknown" as const,
      readTmpUsage: async () => null,
      readGpus: async () => [],
    };
    const a = await readWorldSnapshot({
      ...base,
      readEmulators: async () => [],
    });
    const b = await readWorldSnapshot({
      ...base,
      readEmulators: async () => [{ name: "example-avd", serial: null, started_at: null }],
    });
    expect(worldStateKey(a)).not.toBe(worldStateKey(b));
  });

  test("rounds GPU bytes to 256 MiB steps and reflects owner and change-state updates", async () => {
    const root = await makeTempDir();
    const base = {
      leasesDir: join(root, "leases"),
      emuPoolDir: null,
      quotaLedgerPaths: [],
      now: () => Date.parse("2026-01-05T11:15:00.000Z"),
      checkPostgres: async () => "unknown" as const,
      readTmpUsage: async () => null,
      readEmulators: async () => [],
    };
    const makeGpu = (
      usedBytes: number,
      owner = "child:43",
      state: "pending" | "held" = "pending",
    ) => [
      {
        id: "0000:01:00.0",
        name: "Example Dedicated GPU",
        total_bytes: 32 * gib,
        used_bytes: usedBytes,
        reserved_bytes: 0,
        measured: true,
        workloads: [
          {
            name: "example-render",
            bytes: 16 * gib,
            reserved_bytes: 0,
            activity: "idle" as const,
            uses: [{ owner, epic_id: null, changed: null }],
            change: {
              owner: "coordinator",
              epic_id: null,
              state,
              reason: "reconfigure" as const,
              note: "more context",
            },
          },
        ],
      },
    ];

    const a = await readWorldSnapshot({ ...base, readGpus: async () => makeGpu(16 * gib) });
    const smallMove = await readWorldSnapshot({
      ...base,
      readGpus: async () => makeGpu(16 * gib + 10 * mib),
    });
    const bigMove = await readWorldSnapshot({
      ...base,
      readGpus: async () => makeGpu(16 * gib + 512 * mib),
    });
    const newOwner = await readWorldSnapshot({
      ...base,
      readGpus: async () => makeGpu(16 * gib, "child:99"),
    });
    const newState = await readWorldSnapshot({
      ...base,
      readGpus: async () => makeGpu(16 * gib, "child:43", "held"),
    });

    expect(worldStateKey(a)).toBe(worldStateKey(smallMove));
    // Rounded half up: a step ends in the middle between two multiples of 256 MiB.
    const [below, middle] = [16 * gib + 128 * mib - 1, 16 * gib + 128 * mib].map((usedBytes) =>
      worldStateKey({ ...a, gpus: makeGpu(usedBytes) }),
    );
    expect(below).toBe(worldStateKey(a));
    expect(middle).not.toBe(worldStateKey(a));
    expect(smallMove.gpus?.[0]?.used_bytes).toBe(16 * gib + 10 * mib);
    expect(worldStateKey(a)).not.toBe(worldStateKey(bigMove));
    expect(worldStateKey(a)).not.toBe(worldStateKey(newOwner));
    expect(worldStateKey(a)).not.toBe(worldStateKey(newState));

    const active = structuredClone(a);
    for (const workload of active.gpus?.[0]?.workloads ?? []) workload.activity = "active";
    expect(worldStateKey(a)).not.toBe(worldStateKey(active));
  });
});
