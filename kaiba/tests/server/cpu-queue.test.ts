import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../server/config.ts";
import { readCpuJobs, readCpuQueue } from "../../server/cpu-queue.ts";
import { readWorldSnapshot } from "../../server/world.ts";
import type { WorldLease } from "../../src/shared/contracts.ts";

let root = "";
const cpuDir = () => join(root, "agent-world", "cpu");
const procDir = () => join(root, "proc");
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "kaiba-cpu-"));
  await mkdir(join(cpuDir(), "jobs"), { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const limits = { v: 1, threads: 32, reserve: 8, capacity: 24, services: 12, per_emulator: 4 };
const writeLimits = (change = {}) =>
  writeFile(join(cpuDir(), "queue.json"), JSON.stringify({ ...limits, ...change }));
const idOf = (ticket: number) => ticket.toString(16).padStart(12, "0");
const at = (minute: number) => `2026-12-24T10:${String(minute).padStart(2, "0")}:00.000Z`;

/** The record of a job, and its process unless `start` is null. */
async function writeJob(ticket: number, change: Record<string, unknown> = {}, start: number | null = 500) {
  const running = { state: "running", threads: 4, cpus: [0, 1, 2, 3], ceiling: "cgroup", started_at: at(ticket) };
  const job = {
    ...{ v: 1, id: idOf(ticket), ticket, class: "unit", name: "bun test", folder: "example-app" },
    ...{ owner: "child:43", epic_id: "example-app-42", device: null, key: "a".repeat(64), want: 4, least: 2 },
    ...{ pid: 100 + ticket, pid_start: 500, boot_id: null, since: at(0), cgroup: null, left_at: null },
    ...running,
    ...change,
  };
  await writeFile(join(cpuDir(), "jobs", `${job.id}.json`), JSON.stringify(job));
  if (start === null) return;
  await mkdir(join(procDir(), String(job.pid)), { recursive: true });
  const fields = ["S", ...Array.from({ length: 18 }, () => "1"), String(start), "0"];
  await writeFile(join(procDir(), String(job.pid), "stat"), `${job.pid} (a (b) c) ${fields.join(" ")}\n`);
}
const waiting = { state: "waiting", threads: null, ceiling: null, started_at: null };
const emulatorLease = (device: string | null, stale = false) => ({ class: "emulators", device, stale }) as WorldLease;
const read = (leases: readonly WorldLease[] = []) => readCpuQueue(cpuDir(), procDir(), leases);

test("no queue on a host that never ran a job, and none from a broken file", async () => {
  expect(await read()).toBeUndefined();
  await writeLimits({ capacity: 0 });
  expect(await read()).toBeUndefined();
});

test("who runs comes first and the longest of them on top, then the line", async () => {
  await writeLimits();
  await writeJob(1, waiting);
  await writeJob(2, { started_at: at(9) });
  await writeJob(3, { started_at: at(5), threads: 8 });
  await writeJob(4, waiting);
  const cpu = await read();
  expect(cpu).toMatchObject({ threads: 32, capacity: 24, used: 12, outside: 0 });
  expect(cpu?.jobs.map(({ id }) => id)).toEqual([3, 2, 1, 4].map(idOf));
  expect(Object.keys(cpu?.jobs[0] ?? {}).sort()).toEqual(
    [
      ...["ceiling", "class", "device", "epic_id", "folder", "id", "least"],
      ...["name", "owner", "since", "started_at", "state", "threads", "want"],
    ].sort(),
  );
});

test("a job whose process is gone, or whose PID has another process now, is none", async () => {
  await writeLimits();
  await writeJob(1, {}, null);
  await writeJob(2, {}, 501);
  await writeJob(3, { state: "left", left_at: at(1) });
  await writeJob(4, { class: "other" });
  await writeJob(5);
  await writeFile(join(cpuDir(), "jobs", `${idOf(6)}.json`), "{");
  expect((await readCpuJobs(cpuDir(), procDir())).map(({ ticket }) => ticket)).toEqual([5]);
  // Without `/proc`, the record is all there is.
  await writeJob(7, { pid_start: null }, null);
  expect(await readCpuJobs(cpuDir(), procDir())).toHaveLength(2);
});

test("an emulator outside of the queue counts once, and all of them only up to their share", async () => {
  await writeLimits();
  await writeJob(1, { class: "emulator", device: "emulator-5554" });
  const leases = [emulatorLease("emulator-5554"), emulatorLease("emulator-5556"), emulatorLease("emulator-5558", true)];
  expect(await read(leases)).toMatchObject({ used: 4, outside: 4 });
  expect(await read([...leases, emulatorLease(null), emulatorLease("emulator-5560")])).toMatchObject({ outside: 8 });
});

test("the snapshot of the world has it only when there is one", async () => {
  const options = {
    ...{ leasesDir: join(root, "agent-world", "leases"), emuPoolDir: null, procDir: procDir() },
    ...{ drmDir: join(root, "drm"), checkPostgres: async () => "unknown" as const },
  };
  expect(await readWorldSnapshot(options)).not.toHaveProperty("cpu");
  await writeLimits();
  await writeJob(1);
  expect((await readWorldSnapshot(options)).cpu?.jobs).toHaveLength(1);
});

test("cpuDir is next to the other folders of the gate, and KAIBA_CPU_DIR changes it", () => {
  expect(loadConfig({ XDG_STATE_HOME: "/tmp/state" }).cpuDir).toBe("/tmp/state/agent-world/cpu");
  expect(loadConfig({ KAIBA_CPU_DIR: "/tmp/cpu" }).cpuDir).toBe("/tmp/cpu");
});

test("reads what the gate really writes", async () => {
  const env = { ...process.env, XDG_STATE_HOME: root, TMPDIR: tmpdir(), KAIBA_JOB: "" };
  const gate = join(import.meta.dirname, "../../../bin/epic-gate");
  const words = ["run", "--class", "unit", "--threads", "1", "--owner", "child:43", "--epic", "example-app-42"];
  const job = Bun.spawn([gate, ...words, "--", "sleep", "20"], { env, stdout: "ignore", stderr: "ignore" });
  try {
    const end = Date.now() + 10_000;
    let cpu = await readCpuQueue(cpuDir(), undefined, []);
    // Its record says "waiting" for a moment before the gate starts it.
    while (cpu?.jobs[0]?.state !== "running" && Date.now() < end) {
      await Bun.sleep(50);
      cpu = await readCpuQueue(cpuDir(), undefined, []);
    }
    expect(cpu?.jobs).toMatchObject([{ name: "sleep", state: "running", threads: 1, owner: "child:43" }]);
    expect(cpu?.used).toBe(1);
  } finally {
    job.kill();
    await job.exited;
  }
  // One that is stopped right at its start leaves its record to whoever looks next.
  // It can only be cleared when the last process of the job is gone, which is a moment after the gate itself.
  const jobs = async () => {
    await Bun.spawn([gate, "cpu", "status"], { env, stdout: "ignore" }).exited;
    return readdir(join(cpuDir(), "jobs"));
  };
  const end = Date.now() + 5_000;
  let left = await jobs();
  while (left.length && Date.now() < end) {
    await Bun.sleep(50);
    left = await jobs();
  }
  expect(left).toEqual([]);
}, 20_000);
