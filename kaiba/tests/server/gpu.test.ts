import { afterEach, describe, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { measureGpus, readGpuClaims, readGpus, workloadName } from "../../server/gpu.ts";
import type { WorldGpu, WorldSnapshot } from "../../src/shared/contracts.ts";
import { FIXTURES, readJson } from "../fixtures.ts";

const GOLDEN_TIME = Date.parse("2026-01-05T11:15:00.000Z");
const GOLDEN_HOST = join(FIXTURES, "gpu-host");
const GOLDEN_CLAIMS = join(FIXTURES, "agent-world", "gpu");
const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-gpu-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function writeClaim(
  gpuDir: string,
  fileName: string,
  claim: Record<string, unknown>,
): Promise<void> {
  await mkdir(gpuDir, { recursive: true });
  await writeFile(join(gpuDir, fileName), JSON.stringify(claim));
}

async function makeCard(
  drmDir: string,
  cardName: string,
  files: Record<string, string>,
): Promise<void> {
  const devDir = join(drmDir, cardName, "device");
  await mkdir(devDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    await writeFile(join(devDir, name), content);
  }
}

async function makeProc(
  procDir: string,
  pid: number,
  argv: string[],
  options: { cwd?: string; fds?: Array<{ fd: number; target: string; fdinfo: string }> } = {},
): Promise<void> {
  const dir = join(procDir, String(pid));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "cmdline"), `${argv.join("\0")}\0`);
  if (options.cwd !== undefined) {
    await symlink(options.cwd, join(dir, "cwd"));
  }
  if (options.fds && options.fds.length > 0) {
    await mkdir(join(dir, "fd"), { recursive: true });
    await mkdir(join(dir, "fdinfo"), { recursive: true });
    for (const { fd, target, fdinfo } of options.fds) {
      await symlink(target, join(dir, "fd", String(fd)));
      await writeFile(join(dir, "fdinfo", String(fd)), fdinfo);
    }
  }
}

describe("golden host and claims", () => {
  test("the second measurement of the golden host equals world.json gpus", async () => {
    const world = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;
    let time = GOLDEN_TIME - 40_000;
    const options = {
      gpuDir: GOLDEN_CLAIMS,
      procDir: join(GOLDEN_HOST, "proc"),
      drmDir: join(GOLDEN_HOST, "drm"),
      nvidiaSmi: join(GOLDEN_HOST, "nvidia-smi"),
      homeDir: "/home/user",
      now: () => time,
    };
    const activity = (gpus: WorldGpu[] | null, id: string) =>
      gpus?.find((gpu) => gpu.id === id)?.workloads.map((workload) => workload.activity);
    const first = await readGpus(options);
    // Counters say nothing on their own, but nvidia-smi knows what happens right now.
    expect(activity(first, "0000:01:00.0")).toEqual(["active", "idle", null]);
    expect(activity(first, "0000:02:00.0")).toEqual([null, null, null]);

    time = GOLDEN_TIME;
    const gpus = await readGpus(options);
    expect(gpus).toEqual(world.gpus);
    expect(JSON.stringify(gpus)).not.toContain("example-secret");
    expect(JSON.stringify(gpus)).not.toContain("private");
  });
});

describe("workloadName", () => {
  const home = "/home/user";

  test("extracts --model X and --model=X basename without .gguf (any case)", () => {
    expect(
      workloadName(["/srv/server", "--api-key", "secret", "--model", "/models/Example-A.GGUF"], "/srv/app", home),
    ).toBe("Example-A");
    expect(
      workloadName(["/srv/server", "--model=/models/Example-B.gguf"], "/srv/app", home),
    ).toBe("Example-B");
    expect(
      workloadName(["/srv/server", "--model=/models/Example-C"], "/srv/app", home),
    ).toBe("Example-C");
  });

  test("uses cwd basename without trailing (deleted), skipping /, $HOME, and direct children of /home or /Users", () => {
    expect(workloadName(["python", "main.py"], "/srv/example-render", home)).toBe("example-render");
    expect(workloadName(["python", "main.py"], "/srv/example-render (deleted)", home)).toBe(
      "example-render",
    );
    expect(workloadName(["/usr/bin/app"], "/", home)).toBe("app");
    expect(workloadName(["/usr/bin/app"], home, home)).toBe("app");
    expect(workloadName(["/usr/bin/app"], "/home/example", home)).toBe("app");
    expect(workloadName(["/usr/bin/app"], "/Users/someone", home)).toBe("app");
  });

  // test/epic-gate.sh has the same table in 16o.
  test("ignores slashes at the end of the folder and of the home directory", () => {
    for (const [cwd, homeDir, name] of [
      ["/srv/example-user", "/srv/example-user/", "app"],
      ["/srv/example-user/", "/srv/example-user", "app"],
      ["/srv/example-user//", "/srv/example-user//", "app"],
      ["/srv/example-user/ (deleted)", "/srv/example-user", "app"],
      ["/home/example/", "/srv/example-user", "app"],
      ["/home/", "/srv/example-user", "home"],
      ["/srv/example-render/", "/srv/example-user/", "example-render"],
      ["/srv/example-render", "/", "example-render"],
      ["/", "/srv/example-user", "app"],
      ["/", "/", "app"],
    ] as const) {
      expect([cwd, homeDir, workloadName(["/usr/bin/app"], cwd, homeDir)]).toEqual([cwd, homeDir, name]);
    }
  });

  test("falls back to argv[0] basename up to first whitespace, then unknown", () => {
    expect(
      workloadName(["/usr/lib/example-browser --flag=secret --dir=/home/user/private"], "/home/user", home),
    ).toBe("example-browser");
    expect(workloadName([], null, home)).toBe("unknown");
    expect(workloadName(["server", "--model"], null, home)).toBe("server");
    expect(workloadName(["server", "--model="], "/srv/app", home)).toBe("app");
    expect(workloadName(["server", "--models", "/srv/other"], "/srv/app", home)).toBe("app");
    expect(workloadName(["   "], "/", home)).toBe("unknown");
  });

  test("strips non-printable chars, trims, and cuts to 100 characters", () => {
    const dirty = `/srv/${"x".repeat(120)}\u0007\u001b.gguf`;
    const result = workloadName(["server", "--model", dirty], null, home);
    expect(result.length).toBe(100);
    expect(result).toBe("x".repeat(100));
    // A character is a code point, as in epic-gate, and the cut leaves no space at the end.
    expect(workloadName(["\u{1F600}".repeat(120)], null, home)).toBe("\u{1F600}".repeat(100));
    expect(workloadName(["a", "--model", `${"x".repeat(99)} y`], null, home)).toBe("x".repeat(99));
  });

  test("a home directory behind a link does not name a workload", async () => {
    const root = await makeTempDir();
    const [procDir, drmDir] = [join(root, "proc"), join(root, "drm")];
    await mkdir(join(root, "example-user"));
    await symlink(join(root, "example-user"), join(root, "home-link"));
    await mkdir(drmDir);
    await makeProc(procDir, 10, ["/usr/bin/app"], { cwd: join(root, "example-user") });
    const measurement = await measureGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: "nvidia-smi",
      homeDir: join(root, "home-link"),
      exec: async (_, [query]) =>
        query?.startsWith("--query-gpu=")
          ? "00000000:01:00.0, Example, Dedicated, 32768, 1024\n"
          : "00000000:01:00.0, 10, 1024\n",
    });
    expect(measurement.cards[0]?.name).toBe("Example, Dedicated");
    expect([...(measurement.cards[0]?.workloads.keys() ?? [])]).toEqual(["app"]);
  });
});

describe("measureGpus", () => {
  test("normalizes eight-digit PCI bus IDs from nvidia-smi and handles non-numeric lines", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    await makeCard(drmDir, "card0", {
      vendor: "0x10de\n",
      uevent: "PCI_SLOT_NAME=0000:01:00.0\n",
    });
    await makeProc(procDir, 501, ["python", "run.py"], { cwd: "/srv/example-worker" });

    const exec = async (_cmd: string, args: readonly string[]): Promise<string> => {
      if (args[0]?.startsWith("--query-gpu=")) {
        return "00000000:01:00.0, Example Dedicated GPU, 32768, not-a-number\n";
      }
      return "00000000:01:00.0, 501, 1024\n";
    };

    const gpus = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: "nvidia-smi",
      exec,
      now: () => GOLDEN_TIME,
    });
    expect(gpus).toEqual([
      {
        id: "0000:01:00.0",
        name: "Example Dedicated GPU",
        total_bytes: 32768 * MIB,
        used_bytes: null,
        reserved_bytes: 0,
        measured: true,
        workloads: [
          {
            name: "example-worker",
            bytes: 1024 * MIB,
            reserved_bytes: 0,
            activity: null,
            uses: [],
            change: null,
          },
        ],
      },
    ]);
  });

  test("marks card unmeasured when compute-apps query fails or has a non-numeric memory line", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    await makeCard(drmDir, "card0", {
      vendor: "0x10de\n",
      uevent: "PCI_SLOT_NAME=0000:01:00.0\n",
    });

    const failingApps = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: "nvidia-smi",
      exec: async (_cmd, args) => {
        if (args[0]?.startsWith("--query-gpu=")) {
          return "00000000:01:00.0, Example Dedicated GPU, 32768, 4096\n";
        }
        throw new Error("query failed");
      },
      now: () => GOLDEN_TIME,
    });
    expect(failingApps?.[0]).toMatchObject({
      id: "0000:01:00.0",
      total_bytes: 32768 * MIB,
      used_bytes: 4096 * MIB,
      measured: false,
      workloads: [],
    });

    const badLine = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: "nvidia-smi",
      exec: async (_cmd, args) => {
        if (args[0]?.startsWith("--query-gpu=")) {
          return "00000000:01:00.0, Example Dedicated GPU, 32768, 4096\n";
        }
        return "00000000:01:00.0, 501, [Insufficient Permissions]\n";
      },
      now: () => GOLDEN_TIME,
    });
    expect(badLine?.[0]?.measured).toBe(false);
  });

  test("failed nvidia-smi with DRM 0x10de card lists it with null values and measured: false", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    await mkdir(procDir, { recursive: true });
    await makeCard(drmDir, "card0", {
      vendor: "0x10de\n",
      uevent: "PCI_SLOT_NAME=0000:01:00.0\n",
    });

    const gpus = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: "nvidia-smi",
      exec: async () => {
        throw new Error("ENOENT");
      },
      now: () => GOLDEN_TIME,
    });
    expect(gpus).toEqual([
      {
        id: "0000:01:00.0",
        name: "GPU 0000:01:00.0",
        total_bytes: null,
        used_bytes: null,
        reserved_bytes: 0,
        measured: false,
        workloads: [],
      },
    ]);
  });

  test("never runs nvidia-smi when nvidiaSmi is null", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    await mkdir(procDir, { recursive: true });
    await mkdir(drmDir, { recursive: true });
    let called = false;

    const gpus = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: null,
      exec: async () => {
        called = true;
        return "";
      },
      now: () => GOLDEN_TIME,
    });
    expect(called).toBe(false);
    expect(gpus).toEqual([]);
  });

  test("returns null when neither DRM dir nor nvidia-smi can be read", async () => {
    const root = await makeTempDir();
    const gpus = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir: join(root, "missing-proc"),
      drmDir: join(root, "missing-drm"),
      nvidiaSmi: null,
      now: () => GOLDEN_TIME,
    });
    expect(gpus).toBeNull();
  });

  test("marks cards unmeasured when procDir cannot be read", async () => {
    const root = await makeTempDir();
    const drmDir = join(root, "drm");
    await makeCard(drmDir, "card1", {
      vendor: "0x1002\n",
      uevent: "PCI_SLOT_NAME=0000:02:00.0\n",
      product_name: "Example Integrated GPU\n",
      mem_info_vram_total: String(512 * MIB),
      mem_info_vram_used: String(256 * MIB),
      mem_info_gtt_total: String(108 * GIB),
      mem_info_gtt_used: String(24 * GIB),
    });

    const measurement = await measureGpus({
      gpuDir: join(root, "gpu"),
      procDir: join(root, "missing-proc"),
      drmDir,
      nvidiaSmi: null,
      now: () => GOLDEN_TIME,
    });
    expect(measurement.cards).toHaveLength(1);
    expect(measurement.cards[0]?.measured).toBe(false);
  });

  test("names unified card without product_name from Radeon part of cpuinfo", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    await mkdir(procDir, { recursive: true });
    await writeFile(join(procDir, "cpuinfo"), "model name\t: EXAMPLE CPU w/ Radeon 700M\n");
    await makeCard(drmDir, "card1", {
      vendor: "0x1002\n",
      uevent: "PCI_SLOT_NAME=0000:02:00.0\n",
      mem_info_vram_total: String(512 * MIB),
      mem_info_vram_used: String(256 * MIB),
      mem_info_gtt_total: String(64 * GIB),
      mem_info_gtt_used: String(2 * GIB),
    });

    const gpus = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir,
      nvidiaSmi: null,
      now: () => GOLDEN_TIME,
    });
    expect(gpus?.[0]?.name).toBe("AMD Radeon 700M");
  });
});

describe("claims and merging", () => {
  test("ignores expired, corrupt, and symlinked claim files", async () => {
    const root = await makeTempDir();
    const gpuDir = join(root, "gpu");
    await mkdir(gpuDir, { recursive: true });
    await writeClaim(gpuDir, "live.json", {
      v: 1,
      type: "use",
      pool: "0000:01:00.0",
      target: "example-render",
      owner: "child:43",
      epic_id: "example-app-42",
      need_bytes: null,
      measured_bytes: 4 * GIB,
      acquired_at: "2026-01-05T11:00:00.000Z",
      renewed_at: "2026-01-05T11:00:00.000Z",
      expires_at: "2026-01-05T11:20:00.000Z",
    });
    await writeFile(join(gpuDir, "corrupt.json"), "{not json");
    const outside = join(root, "outside.json");
    await writeFile(
      outside,
      JSON.stringify({
        v: 1,
        type: "use",
        pool: "0000:01:00.0",
        target: "example-render",
        owner: "symlink-owner",
        epic_id: null,
        need_bytes: null,
        measured_bytes: null,
        acquired_at: "2026-01-05T11:00:00.000Z",
        renewed_at: "2026-01-05T11:00:00.000Z",
        expires_at: "2026-01-05T11:20:00.000Z",
      }),
    );
    await symlink(outside, join(gpuDir, "link.json"));

    const claims = await readGpuClaims(gpuDir);
    expect(claims.map((c) => c.owner)).toEqual(["child:43"]);
  });

  test("claim renewed after measurement is not changed, held change suppresses changed, and unlisted card is added", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    const gpuDir = join(root, "gpu");
    await mkdir(procDir, { recursive: true });
    await makeCard(drmDir, "card0", {
      vendor: "0x1002\n",
      uevent: "PCI_SLOT_NAME=0000:02:00.0\n",
      product_name: "Example Integrated GPU\n",
      mem_info_vram_total: String(16 * GIB),
      mem_info_vram_used: String(1 * GIB),
      mem_info_gtt_total: String(8 * GIB),
      mem_info_gtt_used: String(1 * GIB),
    });

    // Claim renewed AFTER GOLDEN_TIME (measurement time) -> must not be marked gone.
    await writeClaim(gpuDir, "renewed-later.json", {
      v: 1,
      type: "use",
      pool: "0000:02:00.0",
      target: "example-fresh",
      owner: "child:1",
      epic_id: null,
      need_bytes: null,
      measured_bytes: 8 * GIB,
      acquired_at: "2026-01-05T11:00:00.000Z",
      renewed_at: "2026-01-05T11:15:02.000Z",
      expires_at: "2026-01-05T11:30:00.000Z",
    });

    // Workload with held change -> suppresses gone/shrunk.
    await writeClaim(gpuDir, "held-use.json", {
      v: 1,
      type: "use",
      pool: "0000:02:00.0",
      target: "example-reloading",
      owner: "child:2",
      epic_id: null,
      need_bytes: null,
      measured_bytes: 8 * GIB,
      acquired_at: "2026-01-05T11:00:00.000Z",
      renewed_at: "2026-01-05T11:00:00.000Z",
      expires_at: "2026-01-05T11:30:00.000Z",
    });
    await writeClaim(gpuDir, "held-change.json", {
      v: 1,
      type: "change",
      pool: "0000:02:00.0",
      target: "example-reloading",
      owner: "child:2",
      epic_id: null,
      state: "held",
      reason: "reconfigure",
      note: "reloading",
      acquired_at: "2026-01-05T11:00:00.000Z",
      renewed_at: "2026-01-05T11:00:00.000Z",
      expires_at: "2026-01-05T11:30:00.000Z",
    });

    // Claim on an unlisted card adds it with name GPU <id>, null values, measured: false.
    await writeClaim(gpuDir, "unlisted.json", {
      v: 1,
      type: "use",
      pool: "0000:09:00.0",
      target: "example-missing",
      owner: "child:3",
      epic_id: null,
      need_bytes: 2 * GIB,
      measured_bytes: null,
      acquired_at: "2026-01-05T11:00:00.000Z",
      renewed_at: "2026-01-05T11:00:00.000Z",
      expires_at: "2026-01-05T11:30:00.000Z",
    });

    const gpus = (await readGpus({
      gpuDir,
      procDir,
      drmDir,
      nvidiaSmi: null,
      now: () => GOLDEN_TIME,
    })) as WorldGpu[];

    const card = gpus.find((g) => g.id === "0000:02:00.0");
    expect(card?.workloads.find((w) => w.name === "example-fresh")?.uses[0]?.changed).toBeNull();
    expect(card?.workloads.find((w) => w.name === "example-reloading")?.uses[0]?.changed).toBeNull();

    const unlisted = gpus.find((g) => g.id === "0000:09:00.0");
    expect(unlisted).toEqual({
      id: "0000:09:00.0",
      name: "GPU 0000:09:00.0",
      total_bytes: null,
      used_bytes: null,
      reserved_bytes: 2 * GIB,
      measured: false,
      workloads: [
        {
          name: "example-missing",
          bytes: null,
          reserved_bytes: 2 * GIB,
          activity: null,
          uses: [{ owner: "child:3", epic_id: null, changed: null }],
          change: null,
        },
      ],
    });
  });
});

describe("measurement cache", () => {
  test("reuses measurement within 5s while seeing new claims, and serves stale measurement while refreshing after 5s", async () => {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    const drmDir = join(root, "drm");
    const gpuDir = join(root, "gpu");
    await cp(join(GOLDEN_HOST, "proc"), procDir, { recursive: true, verbatimSymlinks: true });
    await cp(join(GOLDEN_HOST, "drm"), drmDir, { recursive: true, verbatimSymlinks: true });
    await mkdir(gpuDir, { recursive: true });

    let execCount = 0;
    let currentTime = GOLDEN_TIME;
    let pendingRefresh: PromiseWithResolvers<string> | null = null;
    const exec = async (_cmd: string, args: readonly string[]): Promise<string> => {
      execCount += 1;
      if (pendingRefresh && args[0]?.startsWith("--query-gpu=")) {
        return pendingRefresh.promise;
      }
      if (args[0]?.startsWith("--query-gpu=")) {
        return "00000000:01:00.0, Example Dedicated GPU, 32768, 22528\n";
      }
      return "00000000:01:00.0, 4101, 16384\n";
    };

    const opts = {
      gpuDir,
      procDir,
      drmDir,
      nvidiaSmi: "nvidia-smi",
      exec,
      now: () => currentTime,
    };

    const first = await readGpus(opts);
    expect(execCount).toBe(3);
    expect(first?.[0]?.workloads.find((w) => w.name === "example-render")?.uses).toEqual([]);

    // New claim appears 2s later: measurement is cached, but claim is visible immediately.
    currentTime += 2_000;
    await writeClaim(gpuDir, "fresh.json", {
      v: 1,
      type: "use",
      pool: "0000:01:00.0",
      target: "example-render",
      owner: "child:99",
      epic_id: null,
      need_bytes: null,
      measured_bytes: 16 * GIB,
      acquired_at: "2026-01-05T11:15:01.000Z",
      renewed_at: "2026-01-05T11:15:01.000Z",
      expires_at: "2026-01-05T11:25:01.000Z",
    });
    const second = await readGpus(opts);
    expect(execCount).toBe(3);
    expect(second?.[0]?.workloads.find((w) => w.name === "example-render")?.uses).toEqual([
      { owner: "child:99", epic_id: null, changed: null },
    ]);

    // After 5s: answers immediately with old measurement while refresh runs.
    pendingRefresh = Promise.withResolvers<string>();
    currentTime += 4_000;
    const third = await readGpus(opts);
    expect(third?.[0]?.used_bytes).toBe(22528 * MIB);
    expect(execCount).toBe(4);

    pendingRefresh.resolve("00000000:01:00.0, Example Dedicated GPU, 32768, 1024\n");
    await new Promise((resolve) => setTimeout(resolve, 20));
    const fourth = await readGpus(opts);
    expect(fourth?.[0]?.used_bytes).toBe(1024 * MIB);
  });

  /** A host whose only card has `usedMib` in use, read by `read` at `time`. */
  async function makeMeter() {
    const root = await makeTempDir();
    const procDir = join(root, "proc");
    await mkdir(procDir);
    const meter = {
      time: GOLDEN_TIME,
      usedMib: 1024,
      measurements: 0,
      answer: null as (() => Promise<string>) | null,
      read: () => readGpus(options),
      usedNow: async () => (await meter.read())?.[0]?.used_bytes,
    };
    const options = {
      gpuDir: join(root, "gpu"),
      procDir,
      drmDir: join(root, "drm"),
      nvidiaSmi: "nvidia-smi",
      now: () => meter.time,
      exec: async (_: string, [query]: readonly string[]) => {
        if (!query?.startsWith("--query-gpu=")) return "";
        meter.measurements += 1;
        if (meter.answer) return meter.answer();
        return `00000000:01:00.0, Example GPU, 32768, ${meter.usedMib}\n`;
      },
    };
    expect(await meter.usedNow()).toBe(1024 * MIB);
    meter.usedMib = 2048;
    return meter;
  }

  test("serves the last measurement during a refresh only while it is younger than 30s", async () => {
    const recent = await makeMeter();
    recent.time += 29_999;
    expect(await recent.usedNow()).toBe(1024 * MIB);

    const idle = await makeMeter();
    idle.time += 30_000;
    expect(await idle.usedNow()).toBe(2048 * MIB);
    expect(idle.measurements).toBe(2);
  });

  test("readers after an idle time wait for one and the same measurement", async () => {
    const meter = await makeMeter();
    const { promise, resolve } = Promise.withResolvers<string>();
    meter.answer = () => promise;
    meter.time += 3_600_000;
    let answered = 0;
    const reads = [meter.usedNow(), meter.usedNow()];
    for (const read of reads) read.then(() => (answered += 1));
    await new Promise((done) => setTimeout(done, 50));
    expect(answered).toBe(0);

    resolve("00000000:01:00.0, Example GPU, 32768, 4096\n");
    expect(await Promise.all(reads)).toEqual([4096 * MIB, 4096 * MIB]);
    expect(meter.measurements).toBe(2);
  });

  test("waits for a new measurement when the clock was set back", async () => {
    const meter = await makeMeter();
    meter.time -= 1;
    expect(await meter.usedNow()).toBe(2048 * MIB);
    expect(meter.measurements).toBe(2);
  });

  test("a failed refresh never brings back a measurement from 30s ago", async () => {
    const meter = await makeMeter();
    // Not a text: the measurement itself throws, not only nvidia-smi.
    meter.answer = async () => ({ split: () => [{ trim: () => "x" }] }) as unknown as string;
    meter.time += 10_000;
    expect(await meter.usedNow()).toBe(1024 * MIB);
    await new Promise((done) => setTimeout(done, 20));

    meter.time += 20_000;
    await expect(meter.read()).rejects.toThrow(TypeError);
    await expect(meter.read()).rejects.toThrow(TypeError);

    // Without nvidia-smi and DRM there is nothing to show, as on the first call.
    meter.answer = () => Promise.reject(new Error("no driver"));
    expect(await meter.read()).toBeNull();
    expect(meter.measurements).toBe(5);

    meter.answer = null;
    meter.time += 30_000;
    expect(await meter.usedNow()).toBe(2048 * MIB);
  });
});

describe("DRM cards and clients", () => {
  const CARD = "0000:02:00.0";
  const useClaim = (target: string, owner: string, fields: Record<string, unknown> = {}) => ({
    v: 1,
    type: "use",
    pool: CARD,
    target,
    owner,
    epic_id: null,
    need_bytes: null,
    measured_bytes: null,
    acquired_at: "2026-01-05T11:00:00.000Z",
    renewed_at: "2026-01-05T11:00:00.000Z",
    expires_at: "2026-01-05T11:20:00.000Z",
    ...fields,
  });
  const drmFd = (fd: number, client: number, lines: string[], pdev = CARD) => ({
    fd,
    target: "/dev/dri/renderD128",
    fdinfo: [`drm-client-id:\t${client}`, `drm-pdev:\t${pdev}`, ...lines, ""].join("\n"),
  });

  /** A host with one card that is not from NVIDIA. */
  async function makeHost(cardFiles: Record<string, string> = {}) {
    const root = await makeTempDir();
    const host = { gpuDir: join(root, "gpu"), procDir: join(root, "proc"), drmDir: join(root, "drm") };
    await mkdir(host.procDir);
    await makeCard(host.drmDir, "card0", {
      vendor: "0x1002\n",
      uevent: `DRIVER=example\nPCI_SLOT_NAME=${CARD}\n`,
      product_name: "Example GPU\n",
      mem_info_vram_total: String(8 * GIB),
      mem_info_vram_used: String(GIB),
      mem_info_gtt_total: String(32 * GIB),
      mem_info_gtt_used: String(2 * GIB),
      ...cardFiles,
    });
    const read = () => readGpus({ ...host, nvidiaSmi: null, now: () => GOLDEN_TIME });
    return { ...host, read };
  }

  test("counts GTT for a unified card only, however much of it a discrete card has", async () => {
    const gtt = [drmFd(3, 1, ["drm-resident-vram:\t1 GiB", "drm-resident-gtt:\t4 GiB"])];
    const unified = await makeHost();
    await makeProc(unified.procDir, 10, ["app"], { fds: gtt });
    expect((await unified.read())?.[0]).toMatchObject({
      total_bytes: 40 * GIB,
      used_bytes: 3 * GIB,
      workloads: [{ name: "app", bytes: 5 * GIB }],
    });

    for (const file of ["mem_busy_percent", "pcie_bw"]) {
      const discrete = await makeHost({ [file]: "0\n" });
      await makeProc(discrete.procDir, 10, ["app"], { fds: gtt });
      expect((await discrete.read())?.[0]).toMatchObject({
        total_bytes: 8 * GIB,
        used_bytes: GIB,
        workloads: [{ name: "app", bytes: GIB }],
      });
    }
  });

  test("counts a client once for the lowest PID, whatever descriptors and processes share it", async () => {
    const host = await makeHost();
    const memory = ["drm-resident-vram:\t1 GiB"];
    // As text, "9" comes after "10".
    await makeProc(host.procDir, 9, ["parent"], { fds: [drmFd(3, 1, memory), drmFd(4, 1, memory)] });
    await makeProc(host.procDir, 10, ["child"], { fds: [drmFd(3, 1, memory)] });
    await makeProc(host.procDir, 11, ["other"], {
      fds: [drmFd(3, 2, memory), { ...drmFd(4, 3, memory), target: "/dev/null" }],
    });
    expect((await host.read())?.[0]?.workloads.map(({ name, bytes }) => [name, bytes])).toEqual([
      ["other", GIB],
      ["parent", GIB],
    ]);
  });

  test("prefers drm-resident per region, else takes drm-memory, in every unit", async () => {
    const host = await makeHost();
    await makeProc(host.procDir, 10, ["app"], {
      fds: [
        drmFd(3, 1, [
          "drm-total-vram:\t7 GiB",
          "drm-resident-vram:\t0",
          "drm-memory-vram:\t5 GiB",
          `drm-memory-vram0:\t${GIB}`,
          "drm-memory-gtt:\t1048576 KiB",
          "drm-resident-local1:\t1024 MiB",
          "drm-memory-cpu:\t9 GiB",
        ]),
      ],
    });
    expect((await host.read())?.[0]?.workloads[0]?.bytes).toBe(3 * GIB);
  });

  test("adds up workloads of one name before the limit of 256 MiB", async () => {
    const host = await makeHost();
    const processes: [pid: number, name: string, mib: number][] = [
      [10, "together", 128],
      [11, "together", 128],
      [12, "small", 255],
    ];
    for (const [pid, name, mib] of processes) {
      await makeProc(host.procDir, pid, [name], {
        fds: [drmFd(3, pid, [`drm-resident-vram:\t${mib} MiB`])],
      });
    }
    expect((await host.read())?.[0]?.workloads.map(({ name }) => name)).toEqual(["together"]);

    // With a claim it is listed, however small. Both sizes are in the same step, so the name decides.
    await writeClaim(host.gpuDir, "small.json", useClaim("small", "child:1"));
    expect((await host.read())?.[0]?.workloads).toMatchObject([
      { name: "small", bytes: 255 * MIB, uses: [{ owner: "child:1", changed: null }] },
      { name: "together", bytes: 256 * MIB, uses: [] },
    ]);
  });

  test("lists a card without a known total only with a workload or a live claim", async () => {
    const root = await makeTempDir();
    const drmDir = join(root, "drm");
    const procDir = join(root, "proc");
    const gpuDir = join(root, "gpu");
    await mkdir(procDir);
    await makeCard(drmDir, "card0", { vendor: "0x8086\n", uevent: `PCI_SLOT_NAME=${CARD}\n` });
    const options = { gpuDir, procDir, drmDir, nvidiaSmi: null };
    expect(await readGpus({ ...options, now: () => GOLDEN_TIME })).toEqual([]);

    await writeClaim(gpuDir, "live.json", useClaim("app", "child:1"));
    expect(await readGpus({ ...options, now: () => GOLDEN_TIME })).toMatchObject([
      { id: CARD, total_bytes: null, used_bytes: null, measured: true, workloads: [{ bytes: 0 }] },
    ]);
    expect(await readGpus({ ...options, now: () => GOLDEN_TIME + 60 * 60_000 })).toEqual([]);

    // Another directory, because the measurement of this one is cached.
    const busyProc = join(root, "proc-busy");
    await makeProc(busyProc, 10, ["app"], { fds: [drmFd(3, 1, ["drm-resident-gtt:\t1 GiB"])] });
    const busy = { ...options, gpuDir: join(root, "none"), procDir: busyProc };
    expect(await readGpus({ ...busy, now: () => GOLDEN_TIME })).toMatchObject([
      { id: CARD, total_bytes: null, workloads: [{ name: "app", bytes: GIB }] },
    ]);
  });

  test("reserves the largest need of a workload once, less what it already has", async () => {
    const host = await makeHost();
    await makeProc(host.procDir, 10, ["loading"], {
      fds: [drmFd(3, 1, ["drm-resident-vram:\t1 GiB"])],
    });
    const claims = {
      "a.json": useClaim("loading", "child:1", { need_bytes: 4 * GIB }),
      "b.json": useClaim("loading", "child:2", { need_bytes: 3 * GIB }),
      "c.json": useClaim("next", "child:3", { need_bytes: 2 * GIB }),
      "d.json": useClaim("over", "child:4", {
        need_bytes: 9 * GIB,
        // A claim is over from this moment on.
        expires_at: new Date(GOLDEN_TIME).toISOString(),
      }),
    };
    for (const [file, claim] of Object.entries(claims)) await writeClaim(host.gpuDir, file, claim);
    expect((await host.read())?.[0]).toMatchObject({
      reserved_bytes: 5 * GIB,
      workloads: [
        { name: "loading", reserved_bytes: 3 * GIB, uses: [{ owner: "child:1" }, { owner: "child:2" }] },
        { name: "next", reserved_bytes: 2 * GIB },
      ],
    });
  });

  test("a claim is shrunk below half of what it was, and not at half", async () => {
    const host = await makeHost();
    await makeProc(host.procDir, 10, ["app"], { fds: [drmFd(3, 1, ["drm-resident-vram:\t2 GiB"])] });
    await writeClaim(host.gpuDir, "a.json", useClaim("app", "a", { measured_bytes: 4 * GIB }));
    await writeClaim(host.gpuDir, "b.json", useClaim("app", "b", { measured_bytes: 4 * GIB + 1 }));
    // It was not loaded when this one was made, so it cannot be gone.
    await writeClaim(host.gpuDir, "c.json", useClaim("later", "c", { measured_bytes: 0 }));
    const workloads = (await host.read())?.[0]?.workloads ?? [];
    expect(workloads.map(({ uses }) => uses.map(({ changed }) => changed))).toEqual([
      [null, "shrunk"],
      [null],
    ]);
  });

  test("ignores a claim with an unknown type, a missing field or a wrong value", async () => {
    const root = await makeTempDir();
    const good = useClaim("app", "good");
    const { measured_bytes: _, ...incomplete } = good;
    const change = { ...good, type: "change", state: "held", reason: "wedged", note: "x" };
    for (const [file, claim] of Object.entries({
      "good.json": good,
      "change.json": change,
      "type.json": { ...good, type: "watch" },
      "field.json": incomplete,
      "version.json": { ...good, v: 2 },
      "need.json": { ...good, need_bytes: -1 },
      "pool.json": { ...good, pool: "../../etc" },
      "owner.json": { ...good, owner: "" },
      "state.json": { ...change, state: "waiting" },
      "reason.json": { ...change, reason: "because" },
      "note-empty.json": { ...change, note: "" },
      "note-blank.json": { ...change, note: " \t\n" },
      "list.json": [good] as unknown as Record<string, unknown>,
      "good.json.tmp": good,
      ".good.json": good,
    })) {
      await writeClaim(root, file, claim);
    }
    expect((await readGpuClaims(root)).map(({ type }) => type)).toEqual(["change", "use"]);
    expect(await readGpuClaims(join(root, "missing"))).toEqual([]);
  });
});
