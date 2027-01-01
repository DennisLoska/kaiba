import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { WorldCpu, WorldCpuJob, WorldLease } from "../src/shared/contracts.ts";
import { type CpuJobFile, cpuJobFileSchema, cpuQueueFileSchema, parse } from "../src/shared/schemas.ts";
import { readJsonFiles } from "./fs-util.ts";

/**
 * The jobs that run or wait, by their place in the line. Only `epic-gate` writes them, and nobody else
 * removes the file of one that was killed, so this looks for its process.
 */
export async function readCpuJobs(cpuDir: string, procDir = "/proc"): Promise<CpuJobFile[]> {
  const files = await readJsonFiles(join(cpuDir, "jobs"), cpuJobFileSchema);
  const jobs = files.flatMap(({ name, value }) => (value.id === name && value.state !== "left" ? [value] : []));
  const areAlive = await Promise.all(jobs.map((job) => isAlive(job, procDir)));
  return jobs.filter((_, index) => areAlive[index]).sort((a, b) => a.ticket - b.ticket);
}

/** The start time tells the process from a later one with the same PID. */
async function isAlive({ pid, pid_start }: CpuJobFile, procDir: string): Promise<boolean> {
  // Without one there is no `/proc` to look at.
  if (pid_start === null) return true;
  const stat = await readFile(join(procDir, String(pid), "stat"), "utf8").catch(() => "");
  // The name can itself contain spaces and parentheses. The start time is the 20th field behind it.
  return stat.slice(stat.lastIndexOf(")") + 1).trim().split(" ")[19] === String(pid_start);
}

/** Undefined without a queue on this host. */
export async function readCpuQueue(
  cpuDir: string,
  procDir: string | undefined,
  leases: readonly WorldLease[],
): Promise<WorldCpu | undefined> {
  const limits = await readFile(join(cpuDir, "queue.json"), "utf8")
    .then((text) => parse(cpuQueueFileSchema, JSON.parse(text)))
    .catch(() => null);
  if (!limits) return undefined;
  const jobs = await readCpuJobs(cpuDir, procDir);
  const running = jobs.filter(({ state }) => state === "running");
  const sum = (list: readonly CpuJobFile[]) => list.reduce((total, { threads }) => total + (threads ?? 0), 0);

  // As in `epic-gate`: an emulator with a lease and without a job counts, too, within the share of them all.
  const devices = new Set(jobs.flatMap(({ device }) => device ?? []));
  const without = leases.filter(
    (lease) => lease.class === "emulators" && !lease.stale && !devices.has(lease.device ?? ""),
  );
  const room = Math.max(0, limits.services - sum(running.filter((job) => job.class === "emulator")));
  const startOf = ({ started_at, since }: CpuJobFile) => started_at ?? since;
  return {
    threads: limits.threads,
    capacity: limits.capacity,
    used: sum(running),
    outside: Math.min(without.length * limits.per_emulator, room),
    jobs: [
      ...running.sort((a, b) => startOf(a).localeCompare(startOf(b))),
      ...jobs.filter(({ state }) => state === "waiting"),
    ].map(publicJob),
  };
}

/** Only what the page shows. The file also says where the job runs. */
function publicJob(job: CpuJobFile): WorldCpuJob {
  return {
    id: job.id,
    state: job.state === "running" ? "running" : "waiting",
    class: job.class,
    name: job.name,
    folder: job.folder,
    owner: job.owner,
    epic_id: job.epic_id,
    device: job.device,
    threads: job.threads,
    want: job.want,
    least: job.least,
    ceiling: job.ceiling,
    since: job.since,
    started_at: job.started_at,
  };
}
