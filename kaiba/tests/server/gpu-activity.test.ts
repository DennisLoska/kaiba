import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nextActivity, readGpus } from "../../server/gpu.ts";
import type { ClientWork, GpuMeasurement, MeasuredCard } from "../../server/gpu-measure.ts";

const CARD = "0000:02:00.0";
const APP = `${CARD} app`;
const SECOND = 1_000;
/** The engine time of a client that was busy for `ms`. */
const ms = (value: number) => value * 1e6;

const tempDirs: string[] = [];
afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("nextActivity", () => {
  const client = (engineNs: number | null, change: Partial<ClientWork> = {}): ClientWork => ({
    workload: "app",
    pid: 10,
    engineNs,
    hidesWork: false,
    ...change,
  });
  type Clients = Record<string, ClientWork>;

  /** A measurement of one card, `seconds` after the first. */
  function counted(
    seconds: number,
    clients: Clients,
    { unread = [] as number[], measured = true } = {},
  ): GpuMeasurement {
    const work = { kind: "counters", clients: new Map(Object.entries(clients)) } as const;
    return measurement(seconds, { work, measured }, unread);
  }
  const sampled = (seconds: number, busy: boolean | null) =>
    measurement(seconds, { work: { kind: "now", busy: new Map([["app", busy]]) } });

  function measurement(
    seconds: number,
    card: Pick<MeasuredCard, "work"> & Partial<MeasuredCard>,
    unread: number[] = [],
  ): GpuMeasurement {
    return {
      at: seconds * SECOND,
      steadyAt: seconds * SECOND,
      available: true,
      unread: new Set(unread),
      cards: [
        {
          id: CARD,
          name: "Example GPU",
          total_bytes: null,
          used_bytes: null,
          measured: true,
          optional: false,
          workloads: new Map([["app", 1024 ** 3]]),
          ...card,
        },
      ],
    };
  }

  /** What is known about `app` after each measurement. Somebody has a claim on it at the `claimed` ones. */
  function followClaims(claimed: readonly number[], measurements: readonly GpuMeasurement[]) {
    let last: Parameters<typeof nextActivity>[0] = null;
    return measurements.map((measurement, index) => {
      const claims = new Set(claimed.includes(index) ? [APP] : []);
      last = { measurement, claimed: claims, activity: nextActivity(last, measurement, claims) };
      return last.activity.get(APP);
    });
  }
  /** What is said about `app` after each measurement. */
  const follow = (...measurements: GpuMeasurement[]) =>
    followClaims([], measurements).map((known) => known?.state ?? null);

  test("counters need two measurements, and count as busy from 10% of the time between them", () => {
    const from = counted(0, { a: client(ms(5_000)) });
    expect(follow(from)).toEqual([null]);
    expect(follow(from, counted(10, { a: client(ms(5_000)) }))).toEqual([null, "idle"]);
    expect(follow(from, counted(10, { a: client(ms(5_999)) }))).toEqual([null, "idle"]);
    expect(follow(from, counted(10, { a: client(ms(6_000)) }))).toEqual([null, "active"]);
  });

  test("the clients of a workload count together", () => {
    const from = counted(0, { a: client(0), b: client(0, { pid: 11 }) });
    const to = counted(10, { a: client(ms(500)), b: client(ms(500), { pid: 11 }) });
    expect(follow(from, to)).toEqual([null, "active"]);
  });

  test("a new client counts with all it has", () => {
    const from = counted(0, {});
    expect(follow(from, counted(10, { a: client(ms(1_000)) }))).toEqual([null, "active"]);
    expect(follow(from, counted(10, { a: client(ms(100)) }))).toEqual([null, "idle"]);
  });

  test("a client of a process that could not be read before is not new", () => {
    const from = counted(0, {}, { unread: [10] });
    const to = counted(10, { a: client(ms(900_000)) });
    expect(follow(from, to)).toEqual([null, null]);
    expect(follow(from, to, counted(20, { a: client(ms(900_000)) }))).toEqual([null, null, "idle"]);
  });

  test("a card that could not be measured before says nothing about its clients", () => {
    const from = counted(0, {}, { measured: false });
    expect(follow(from, counted(10, { a: client(ms(900_000)) }))).toEqual([null, null]);
    expect(follow(sampled(0, null), counted(10, { a: client(ms(900_000)) }))).toEqual([null, null]);
  });

  test("a gap of more than 60 seconds says nothing, and one of 60 does", () => {
    const from = counted(0, { a: client(0) });
    expect(follow(from, counted(60, { a: client(0) }))).toEqual([null, "idle"]);
    expect(follow(from, counted(60.001, { a: client(0) }))).toEqual([null, null]);
    expect(follow(from, counted(60.001, { a: client(ms(60_000)) }))).toEqual([null, null]);
  });

  test("a clock that was set back or stands still says nothing", () => {
    const from = counted(100, { a: client(0) });
    expect(follow(from, counted(100, { a: client(ms(1)) }))).toEqual([null, null]);
    expect(follow(from, counted(40, { a: client(ms(9_000)) }))).toEqual([null, null]);
    // Nobody knows how long ago it was busy, either.
    const busy = counted(110, { a: client(ms(9_000)) });
    expect(follow(from, busy, counted(50, { a: client(ms(9_000)) }))).toEqual([null, "active", null]);
  });

  test("a counter that shrinks is unknown, and hides no work of the others", () => {
    const from = counted(0, { a: client(ms(5_000)), b: client(0) });
    expect(follow(from, counted(10, { a: client(0), b: client(0) }))).toEqual([null, null]);
    expect(follow(from, counted(10, { a: client(0), b: client(ms(1_000)) }))).toEqual([null, "active"]);
  });

  test("a client that is gone may have worked until then", () => {
    const from = counted(0, { a: client(0), b: client(0) });
    const to = counted(10, { b: client(0) });
    expect(follow(from, to)).toEqual([null, null]);
    expect(follow(from, to, counted(20, { b: client(0) }))).toEqual([null, null, "idle"]);
  });

  test("a client without a counter is unknown, also when the counter appears later", () => {
    const none = counted(0, { a: client(null) });
    expect(follow(none, counted(10, { a: client(null) }))).toEqual([null, null]);
    expect(follow(none, counted(10, { a: client(ms(900_000)) }))).toEqual([null, null]);
    const both = [
      counted(0, { a: client(null), b: client(0) }),
      counted(10, { a: client(null), b: client(ms(1_000)) }),
    ];
    expect(follow(...both)).toEqual([null, "active"]);
  });

  test("a process with work that the counters miss is never idle, but can be busy", () => {
    const hides = { hidesWork: true };
    const from = counted(0, { a: client(0, hides) });
    expect(follow(from, counted(10, { a: client(0, hides) }))).toEqual([null, null]);
    expect(follow(from, counted(10, { a: client(ms(1_000), hides) }))).toEqual([null, "active"]);
  });

  test("a sample counts at once", () => {
    expect(follow(sampled(0, true))).toEqual(["active"]);
    expect(follow(sampled(0, false))).toEqual(["idle"]);
    expect(follow(sampled(0, null))).toEqual([null]);
  });

  test("work is remembered for 60 seconds, through idle and unknown measurements", () => {
    const [busy, quiet] = [(at: number) => sampled(at, true), (at: number) => sampled(at, false)];
    expect(follow(busy(0), quiet(5), sampled(30, null), quiet(60), quiet(61))).toEqual([
      "active",
      "active",
      "active",
      "active",
      "idle",
    ]);
    expect(follow(busy(0), sampled(61, null))).toEqual(["active", null]);
    // nvidia-smi can fail once, and then no workload is listed.
    const failed = measurement(5, { work: { kind: "now", busy: new Map() }, workloads: new Map() });
    expect(follow(busy(0), failed, quiet(10)).at(-1)).toBe("active");
    expect(follow(busy(0), busy(40), quiet(80), quiet(101))).toEqual([
      "active",
      "active",
      "active",
      "idle",
    ]);
  });

  test("work counts as claimed by the claims at that time and at the measurement before", () => {
    const wasClaimed = (claimed: number[], ...measurements: GpuMeasurement[]) =>
      followClaims(claimed, measurements).map((known) => known?.wasClaimed);
    const [busy, quiet] = [(at: number) => sampled(at, true), (at: number) => sampled(at, false)];
    expect(wasClaimed([0], busy(0), quiet(5), quiet(10))).toEqual([true, true, true]);
    // The counters at second 5 are also those of the time before the release.
    expect(wasClaimed([0], busy(0), busy(5), busy(10), quiet(15))).toEqual([true, true, false, false]);
    expect(wasClaimed([1], busy(0), quiet(5), busy(10))).toEqual([false, false, true]);
    // Too long ago.
    expect(wasClaimed([0], quiet(0), busy(61))).toEqual([false, false]);
  });
});

/** A host with one NVIDIA card and what nvidia-smi says about it. `pmon` null fails. */
async function readNvidia(apps: string, pmon: string | null, gpus = "00000000:01:00.0, A, 32768, 1\n") {
  const root = await mkdtemp(join(tmpdir(), "kaiba-activity-test-"));
  tempDirs.push(root);
  await mkdir(join(root, "proc"));
  for (const pid of [501, 502, 503]) {
    await mkdir(join(root, "proc", String(pid)));
    await writeFile(join(root, "proc", String(pid), "cmdline"), `app-${pid === 503 ? 501 : pid}\0`);
  }
  const asked: string[] = [];
  const result = await readGpus({
    gpuDir: join(root, "gpu"),
    procDir: join(root, "proc"),
    drmDir: join(root, "drm"),
    nvidiaSmi: "nvidia-smi",
    now: () => 1_000_000,
    exec: async (_, args) => {
      asked.push(args.join(" "));
      if (args[0]?.startsWith("--query-gpu=")) return gpus;
      if (args[0]?.startsWith("--query-compute-apps=")) return apps;
      if (pmon === null) throw new Error("not supported");
      return pmon;
    },
  });
  const activity = Object.fromEntries(
    (result ?? []).flatMap(({ id, workloads }) =>
      workloads.map((workload) => [`${id.slice(5, 7)} ${workload.name}`, workload.activity]),
    ),
  );
  return { activity, asked };
}

describe("the activity on an NVIDIA card", () => {
  const app = (pid: number, bus = "01") => `00000000:${bus}:00.0, ${pid}, 1024\n`;
  const HEAD = "# gpu  pid  type  sm  mem  enc  dec  command\n# Idx  #  C/G  %  %  %  %  name\n";

  test("is one sample of pmon, busy from 10% of sm, enc or dec", async () => {
    for (const [cells, expected] of [
      ["10 0 - -", "active"],
      ["- - 10 -", "active"],
      ["- - - 10", "active"],
      ["9 99 9 9", "idle"],
      ["- - - -", "idle"],
      ["? - - -", null],
      ["? - 50 -", "active"],
    ] as const) {
      const { activity, asked } = await readNvidia(app(501), `${HEAD}    0  501  C  ${cells}  python x\n`);
      expect([cells, activity["01 app-501"]]).toEqual([cells, expected]);
      expect(asked.at(-1)).toBe("pmon -c 1 -s u");
    }
  });

  test("goes by the names of the columns, and is unknown when one is missing", async () => {
    const moved = "# gpu  type  pid  dec  enc  sm  command\n  0  C  501  -  -  50  x\n";
    expect((await readNvidia(app(501), moved)).activity).toEqual({ "01 app-501": "active" });
    const missing = "# gpu  pid  type  sm  enc  command\n  0  501  C  50  -  x\n";
    expect((await readNvidia(app(501), missing)).activity).toEqual({ "01 app-501": null });
  });

  test("is unknown without an answer or for a process that is not listed", async () => {
    expect((await readNvidia(app(501), null)).activity).toEqual({ "01 app-501": null });
    expect((await readNvidia(app(501), "")).activity).toEqual({ "01 app-501": null });
    expect((await readNvidia(app(501), `${HEAD}  0  -  -  -  -  -  -  -\n`)).activity).toEqual({
      "01 app-501": null,
    });
  });

  test("of several processes: one that is busy is enough, but all have to be idle", async () => {
    const apps = app(501) + app(503);
    const rows = (first: string, second: string) =>
      `${HEAD}  0  501  C  ${first}  - - -  x\n${second && `  0  503  C  ${second}  - - -  x\n`}`;
    for (const [pmon, expected] of [
      [rows("-", "50"), "active"],
      [rows("-", "-"), "idle"],
      [rows("-", ""), null],
      [rows("50", ""), "active"],
    ] as const) {
      expect((await readNvidia(apps, pmon)).activity).toEqual({ "01 app-501": expected });
    }
  });

  test("finds the card by its position, also after one that cannot be used", async () => {
    const gpus = "00000000:01:00.0, A, 32768, 1\nbroken\n00000000:03:00.0, C, 32768, 1\n";
    const pmon = `${HEAD}  0  501  C  -  -  -  -  x\n  2  502  C  80  -  -  -  x\n`;
    expect((await readNvidia(app(501) + app(502, "03"), pmon, gpus)).activity).toEqual({
      "01 app-501": "idle",
      "03 app-502": "active",
    });
  });
});

test("a workload whose memory is unknown or 0 has no activity, even while it works", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaiba-activity-test-"));
  tempDirs.push(root);
  await mkdir(join(root, "proc", "501"), { recursive: true });
  await writeFile(join(root, "proc", "501", "cmdline"), "app\0");
  const claim = {
    v: 1,
    type: "use",
    pool: "0000:01:00.0",
    target: "app",
    owner: "child:1",
    epic_id: null,
    need_bytes: null,
    measured_bytes: null,
    acquired_at: "2026-01-05T11:00:00.000Z",
    renewed_at: "2026-01-05T11:00:00.000Z",
    expires_at: "2026-01-05T11:20:00.000Z",
  };
  await mkdir(join(root, "gpu"));
  await writeFile(join(root, "gpu", "claim.json"), JSON.stringify(claim));
  const read = async (apps: string) =>
    (
      await readGpus({
        gpuDir: join(root, "gpu"),
        procDir: join(root, "proc"),
        drmDir: join(root, "drm"),
        nvidiaSmi: "nvidia-smi",
        now: () => Date.parse("2026-01-05T11:15:00.000Z"),
        exec: async (_, [first]) => {
          if (first?.startsWith("--query-gpu=")) return "00000000:01:00.0, A, 32768, 1\n";
          return first === "pmon" ? "# gpu pid sm enc dec\n0 501 99 - -\n" : apps;
        },
      })
    )?.[0]?.workloads;
  const known = "00000000:01:00.0, 501, 1024\n";
  expect(await read(known)).toMatchObject([{ bytes: 1024 ** 3, activity: "active" }]);
  // The memory of another process is hidden, so no size on this card can be trusted.
  expect(await read(`${known}00000000:01:00.0, 502, [N/A]\n`)).toMatchObject([
    { bytes: null, activity: null },
  ]);
  expect(await read("00000000:01:00.0, 501, 0\n")).toMatchObject([{ bytes: 0, activity: null }]);
});

test("a workload is idle after its last claim has ended, until it works again", async () => {
  const root = await mkdtemp(join(tmpdir(), "kaiba-activity-test-"));
  tempDirs.push(root);
  await mkdir(join(root, "proc", "501"), { recursive: true });
  await writeFile(join(root, "proc", "501", "cmdline"), "app\0");
  await mkdir(join(root, "gpu"));
  const path = join(root, "gpu", "claim.json");
  const write = (fields: object) =>
    writeFile(
      path,
      JSON.stringify({
        v: 1,
        pool: "0000:01:00.0",
        target: "app",
        owner: "child:1",
        epic_id: null,
        acquired_at: "2026-01-05T11:00:00.000Z",
        renewed_at: "2026-01-05T11:00:00.000Z",
        expires_at: "2026-01-05T11:20:00.000Z",
        ...fields,
      }),
    );
  const use = { type: "use", need_bytes: null, measured_bytes: null };
  const change = { type: "change", reason: "reconfigure", note: "More context" };
  const host = { time: Date.parse("2026-01-05T11:00:00.000Z"), busy: 99 };
  /** 31 seconds after the last one it waits for a new measurement, and after 1 it gets the last one. */
  const readAfter = async (seconds: number) => {
    host.time += seconds * SECOND;
    const gpus = await readGpus({
      gpuDir: join(root, "gpu"),
      procDir: join(root, "proc"),
      drmDir: join(root, "drm"),
      nvidiaSmi: "nvidia-smi",
      now: () => host.time,
      exec,
    });
    return gpus?.[0]?.workloads[0]?.activity;
  };
  const exec = async (_: string, [first]: readonly string[]) => {
    if (first?.startsWith("--query-gpu=")) return "00000000:01:00.0, A, 32768, 1\n";
    return first === "pmon" ? `# gpu pid sm enc dec\n0 501 ${host.busy} - -\n` : "00000000:01:00.0, 501, 1024\n";
  };

  await write(use);
  expect(await readAfter(0)).toBe("active");
  await unlink(path);
  expect(await readAfter(1)).toBe("idle");
  // A change that is only requested explains no work, and a held one does.
  await write({ ...change, state: "pending" });
  expect(await readAfter(1)).toBe("idle");
  await write({ ...change, state: "held" });
  expect(await readAfter(1)).toBe("active");
  await write({ ...use, expires_at: new Date(host.time + SECOND).toISOString() });
  expect(await readAfter(1)).toBe("idle");
  host.busy = 0;
  expect(await readAfter(31)).toBe("idle");

  host.busy = 99;
  expect(await readAfter(31)).toBe("active");
  await write({ ...change, state: "pending", expires_at: "2026-01-05T12:00:00.000Z" });
  expect(await readAfter(31)).toBe("active");
});

describe("the activity on a DRM card", () => {
  async function makeHost() {
    const root = await mkdtemp(join(tmpdir(), "kaiba-activity-test-"));
    tempDirs.push(root);
    const host = { gpuDir: join(root, "gpu"), procDir: join(root, "proc"), drmDir: join(root, "drm") };
    const device = join(host.drmDir, "card0", "device");
    await mkdir(device, { recursive: true });
    await writeFile(join(device, "vendor"), "0x1002\n");
    await writeFile(join(device, "uevent"), `PCI_SLOT_NAME=${CARD}\n`);
    await mkdir(join(host.procDir, "10", "fd"), { recursive: true });
    await mkdir(join(host.procDir, "10", "fdinfo"));
    await writeFile(join(host.procDir, "10", "cmdline"), "app\0");
    let time = 1_000_000;
    return {
      /** Replaces what the process says about its only client. */
      async client(lines: string[], driver = "amdgpu", fd = 3, id = 1) {
        const link = join(host.procDir, "10", "fd", String(fd));
        await unlink(link).catch(() => {});
        await symlink("/dev/dri/renderD128", link);
        await writeFile(
          join(host.procDir, "10", "fdinfo", String(fd)),
          [
            `drm-driver:\t${driver}`,
            `drm-client-id:\t${id}`,
            `drm-pdev:\t${CARD}`,
            "drm-resident-vram:\t1 GiB",
            ...lines,
            "",
          ].join("\n"),
        );
      },
      open: (target: string) => symlink(target, join(host.procDir, "10", "fd", "9")),
      /** 40 seconds after the last one, so the caller waits for a new measurement. */
      async read() {
        time += 40 * SECOND;
        const gpus = await readGpus({ ...host, nvidiaSmi: null, now: () => time });
        return gpus?.[0]?.workloads.find(({ name }) => name === "app")?.activity;
      },
    };
  }

  test("adds up every engine, and leaves out capacities and other keys", async () => {
    const host = await makeHost();
    await host.client(["drm-engine-gfx:\t0 ns", "drm-engine-compute:\t0 ns"]);
    expect(await host.read()).toBeNull();
    await host.client([
      `drm-engine-gfx:\t${ms(1_999)} ns`,
      `drm-engine-compute:\t${ms(1_999)} ns`,
      `drm-engine-capacity-compute:\t${ms(9_000)} ns`,
      `drm-cycles-gfx:\t${ms(9_000)}`,
    ]);
    expect(await host.read()).toBe("idle");
    await host.client([`drm-engine-gfx:\t${ms(4_000)} ns`, `drm-engine-compute:\t${ms(4_000)} ns`]);
    expect(await host.read()).toBe("active");
  });

  test("without a line of an engine, only amdgpu says that nothing was used", async () => {
    for (const [driver, expected] of [["amdgpu", "idle"], ["i915", null]] as const) {
      const host = await makeHost();
      await host.client([], driver);
      expect(await host.read()).toBeNull();
      expect(await host.read()).toBe(expected);
    }
  });

  test("a value that is not a time is unknown", async () => {
    const host = await makeHost();
    await host.client(["drm-engine-gfx:\t0 ns", "drm-engine-compute:\tmany ns"]);
    await host.read();
    expect(await host.read()).toBeNull();
  });

  test("a process with /dev/kfd open is never idle", async () => {
    const host = await makeHost();
    await host.client(["drm-engine-gfx:\t0 ns"]);
    await host.open("/dev/kfd");
    await host.read();
    expect(await host.read()).toBeNull();
    await host.client([`drm-engine-gfx:\t${ms(4_000)} ns`]);
    expect(await host.read()).toBe("active");
  });

  test("a descriptor of the card that cannot be read could be the one that works", async () => {
    const host = await makeHost();
    await host.client(["drm-engine-gfx:\t0 ns"]);
    await host.open("/dev/dri/renderD128");
    await host.read();
    expect(await host.read()).toBeNull();
    // What it says later was not done just now.
    await host.client([`drm-engine-gfx:\t${ms(900_000)} ns`], "amdgpu", 9, 2);
    expect(await host.read()).toBeNull();
    expect(await host.read()).toBe("idle");
  });
});
