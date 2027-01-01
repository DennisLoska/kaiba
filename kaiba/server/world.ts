import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  COUNTED_LEASE_CLASSES,
  EMULATOR_SERIAL_PATTERN,
  LEASE_CLASSES,
  type LeaseClass,
  REPO_PATTERN,
  SCOPED_LEASE_CLASSES,
  type WorldGpu,
  type WorldLease,
  type WorldObservedDevice,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import { leaseFileSchema, parse, worldSnapshotSchema } from "../src/shared/schemas.ts";
import { readRunningAgents } from "./agents.ts";
import { DEFAULT_LEASE_CAPACITIES } from "./config.ts";
import { readCpuQueue } from "./cpu-queue.ts";
import { listDir, normalizeIsoTimestamp, regularDirStat, regularFileStat } from "./fs-util.ts";
import { readGateWaits, worldWaits } from "./gate-waits.ts";
import { gpuSteps, readGpuClaims, readGpus } from "./gpu.ts";
import { type RunningEmulator, readEmulators } from "./observed.ts";
import { discoverQuotaLedgerPaths, readQuota } from "./quota.ts";

const SCOPED_CLASSES: readonly string[] = SCOPED_LEASE_CLASSES;
const UNSCOPED_CLASSES: readonly string[] = LEASE_CLASSES.filter(
  (leaseClass) => !SCOPED_CLASSES.includes(leaseClass),
);
const COUNTED_UNSCOPED_CLASSES: readonly string[] = COUNTED_LEASE_CLASSES.filter(
  (leaseClass) => !SCOPED_CLASSES.includes(leaseClass),
);
const DEFAULT_EMU_TTL_MS = 30 * 60 * 1000;
const PG_ISREADY_TIMEOUT_MS = 1_500;
const MAX_OWNER_LENGTH = 100;
/** What a temp database gets when its lease does not say how large it will be. */
const DEFAULT_TMP_NEED_BYTES = 2 * 1024 ** 3;

export type PostgresStatus = WorldSnapshot["postgres"];
type TmpUsage = Pick<NonNullable<WorldSnapshot["tmp"]>, "total_bytes" | "used_bytes" | "used_percent">;

export interface WorldReaderOptions {
  readonly leasesDir: string;
  /** `gpu/` next to `leasesDir` by default. */
  readonly gpuDir?: string;
  /** `waits/` next to `leasesDir` by default. */
  readonly waitsDir?: string;
  /** `cpu/` next to `leasesDir` by default. */
  readonly cpuDir?: string;
  readonly emuPoolDir: string | null;
  readonly capacities?: Readonly<Record<LeaseClass, number>>;
  readonly quotaLedgerPaths?: readonly string[] | null;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly procDir?: string;
  readonly drmDir?: string;
  /** Without it, NVIDIA cards are not measured. */
  readonly nvidiaSmi?: string | null;
  /** `AGENT_WORLD_TMP_PATH` of `env` by default, else `/tmp`. */
  readonly tmpPath?: string;
  readonly now?: () => number;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly checkPostgres?: () => Promise<PostgresStatus>;
  readonly readTmpUsage?: () => Promise<TmpUsage | null>;
  readonly readEmulators?: () => Promise<readonly RunningEmulator[] | null>;
  readonly readGpus?: () => Promise<WorldGpu[] | null>;
}

/** Exit 3, a timeout, a missing program and any other failure are "unknown". */
const PG_STATUS_BY_EXIT_CODE: Readonly<Record<string, PostgresStatus>> = {
  1: "rejecting",
  2: "no-response",
};

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function defaultCheckPostgres(): Promise<PostgresStatus> {
  return new Promise((resolve) => {
    execFile(
      "pg_isready",
      ["-q"],
      { shell: false, timeout: PG_ISREADY_TIMEOUT_MS, maxBuffer: 16 * 1024 },
      (error) => {
        if (!error) resolve("accepting");
        else if (error.killed) resolve("unknown");
        else resolve(PG_STATUS_BY_EXIT_CODE[String(error.code)] ?? "unknown");
      },
    );
  });
}

export async function defaultReadTmpUsage(tmpPath = "/tmp"): Promise<TmpUsage | null> {
  try {
    const stats = await statfs(tmpPath);
    const totalBytes = Math.trunc(stats.bsize * stats.blocks);
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return null;
    const freeBytes = Math.trunc(stats.bsize * stats.bfree);
    const usedBytes = Math.max(0, Math.min(totalBytes, totalBytes - freeBytes));
    return {
      total_bytes: totalBytes,
      used_bytes: usedBytes,
      used_percent: Math.round((usedBytes / totalBytes) * 1000) / 10,
    };
  } catch {
    return null;
  }
}

export async function readWorldSnapshot(options: WorldReaderOptions): Promise<WorldSnapshot> {
  const nowMs = (options.now ?? Date.now)();
  const ts = new Date(nowMs).toISOString();
  const capacities = options.capacities ?? DEFAULT_LEASE_CAPACITIES;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;
  const tmpPath = options.tmpPath ?? (options.env?.AGENT_WORLD_TMP_PATH?.trim() || "/tmp");

  const gpuDir = options.gpuDir ?? join(options.leasesDir, "..", "gpu");
  const waitsDir = options.waitsDir ?? join(options.leasesDir, "..", "waits");

  const ledgerPaths =
    options.quotaLedgerPaths ??
    (options.homeDir ? await discoverQuotaLedgerPaths(options.homeDir, options.env) : []);

  const [agentWorldResult, emuLeases, tmpUsage, postgres, quota, emulators, gpus, agents, claims, waits] =
    await Promise.all([
      readAgentWorldLeases(options.leasesDir, ts),
      options.emuPoolDir ? readEmuPoolLeases(options.emuPoolDir, ts, isPidAlive) : [],
      options.readTmpUsage ? options.readTmpUsage() : defaultReadTmpUsage(tmpPath),
      (options.checkPostgres ?? defaultCheckPostgres)(),
      readQuota({ ledgerPaths, nowMs, homeDir: options.homeDir, env: options.env }),
      options.readEmulators
        ? options.readEmulators()
        : readEmulators({
            procDir: options.procDir,
            runtimeDir: options.env?.XDG_RUNTIME_DIR,
            now: options.now,
          }),
      options.readGpus
        ? options.readGpus()
        : readGpus({
            gpuDir,
            procDir: options.procDir ?? "/proc",
            drmDir: options.drmDir ?? "/sys/class/drm",
            nvidiaSmi: options.nvidiaSmi ?? null,
            homeDir: options.homeDir,
            now: options.now,
          }),
      readRunningAgents({ procDir: options.procDir, now: options.now }),
      readGpuClaims(gpuDir),
      readGateWaits(waitsDir),
    ]);

  const leases = [...agentWorldResult.leases, ...emuLeases].sort(compareLeases);

  // Track used count per capacity key: `<class>` or `<class>:<scope>`.
  const usedCounts = new Map<string, number>();
  const incUsed = (key: string) => usedCounts.set(key, (usedCounts.get(key) ?? 0) + 1);

  // Stale agent-world leases still occupy their slots until reaped.
  for (const { class: leaseClass, scope } of agentWorldResult.leases) {
    incUsed(scope === null ? leaseClass : `${leaseClass}:${scope}`);
  }
  // Orphan .lock directories without a valid lease.json count in capacity only.
  for (const orphanKey of agentWorldResult.orphanCapacityKeys) incUsed(orphanKey);
  // Live emu-pool leases count as used emulators; stale ones do not.
  for (const lease of emuLeases) {
    if (!lease.stale) incUsed("emulators");
  }

  const scopedKeys = [...usedCounts.keys()]
    .filter((key) => key.includes(":"))
    .sort((a, b) => a.localeCompare(b));
  const capacity = [...COUNTED_UNSCOPED_CLASSES, ...scopedKeys].map((key) => ({
    class: key,
    used: usedCounts.get(key) ?? 0,
    total: capacities[key.split(":", 1)[0] as LeaseClass],
  }));
  const devices = emulators && matchEmulators(emulators, leases, ts);
  const cpuDir = options.cpuDir ?? join(options.leasesDir, "..", "cpu");
  const cpu = await readCpuQueue(cpuDir, options.procDir, leases);

  return parse(worldSnapshotSchema, {
    ts,
    leases,
    waits: worldWaits(waits, leases, claims, ts),
    capacity,
    gpus,
    tmp: tmpUsage && {
      ...tmpUsage,
      // systemd lets one user fill 80% of /tmp, and `df` does not show that.
      limit_bytes: Math.floor((tmpUsage.total_bytes * 4) / 5),
      reserved_bytes: reservedTmpBytes(agentWorldResult),
    },
    postgres,
    quota,
    observed: [{ class: "emulators", devices }],
    agents,
    ...(cpu ? { cpu } : {}),
  });
}

/** Stale leases count until they are reaped, and a broken one counts as one that does not say its size. */
function reservedTmpBytes({ leases, orphanCapacityKeys }: AgentWorldLeases): number {
  const orphans = orphanCapacityKeys.filter((key) => key === "heavy-tmp-db").length;
  return leases.reduce(
    (sum, lease) => sum + (lease.need_bytes ?? 0),
    orphans * DEFAULT_TMP_NEED_BYTES,
  );
}

/** Who holds each emulator, or why nobody does. */
export function matchEmulators(
  emulators: readonly RunningEmulator[],
  leases: readonly WorldLease[],
  nowIso: string,
): WorldObservedDevice[] {
  const own = leases.filter((lease) => lease.class === "emulators");
  const live = own.filter(({ stale }) => !stale);
  const stale = own.filter((lease) => lease.stale);
  const running = new Set(emulators.map(({ serial }) => serial));
  const saysNoDevice = live.some(({ device }) => device === null);
  const namesUnseenDevice = live.some(({ device }) => device !== null && !running.has(device));

  const whyUnheld = ({ serial, started_at }: RunningEmulator): WorldObservedDevice["unheld"] => {
    const ends = stale
      // One that ended before this emulator started was for another one on the same port.
      .filter(({ device, expires_at }) => device === serial && expires_at >= (started_at ?? ""))
      .map(({ expires_at }) => expires_at)
      .sort();
    const end = serial === null ? undefined : ends.at(-1);
    // Stale with time left: the process of its holder is gone.
    if (end !== undefined) return end > nowIso ? "holder-gone" : "expired";
    return saysNoDevice || (serial === null && namesUnseenDevice) ? "unclear" : "no-lease";
  };

  return emulators.map((emulator) => {
    const lease = live.find(({ device }) => device !== null && device === emulator.serial);
    return {
      ...emulator,
      holder: lease ? { owner: lease.owner, epic_id: lease.epic_id, source: lease.source } : null,
      unheld: lease ? null : whyUnheld(emulator),
    };
  });
}

function compareLeases(a: WorldLease, b: WorldLease): number {
  return (
    a.class.localeCompare(b.class) ||
    (a.scope ?? "").localeCompare(b.scope ?? "") ||
    a.slot - b.slot ||
    a.source.localeCompare(b.source)
  );
}

/** Every lease of the host, as in a snapshot of the world. */
export async function readLeases(
  { leasesDir, emuPoolDir, isPidAlive = defaultIsPidAlive }: Pick<
    WorldReaderOptions,
    "leasesDir" | "emuPoolDir" | "isPidAlive"
  >,
  nowIso: string,
): Promise<WorldLease[]> {
  const [{ leases }, emulators] = await Promise.all([
    readAgentWorldLeases(leasesDir, nowIso),
    emuPoolDir ? readEmuPoolLeases(emuPoolDir, nowIso, isPidAlive) : [],
  ]);
  return [...leases, ...emulators];
}

interface AgentWorldLeases {
  readonly leases: readonly WorldLease[];
  /** One for each lock directory without a valid lease. */
  readonly orphanCapacityKeys: readonly string[];
}

async function readAgentWorldLeases(
  leasesDir: string,
  nowIso: string,
): Promise<AgentWorldLeases> {
  const leases: WorldLease[] = [];
  const orphanCapacityKeys: string[] = [];

  for (const entry of await listDir(leasesDir)) {
    const dirPath = join(leasesDir, entry);
    if (!entry.endsWith(".lock") || !(await regularDirStat(dirPath))) continue;

    const leasePath = join(dirPath, "lease.json");
    if (await regularFileStat(leasePath)) {
      try {
        const parsed = parse(leaseFileSchema, JSON.parse(await readFile(leasePath, "utf8")));
        leases.push({
          class: parsed.class,
          scope: parsed.scope,
          slot: parsed.slot,
          owner: parsed.owner,
          epic_id: parsed.epic_id,
          acquired_at: parsed.acquired_at,
          expires_at: parsed.expires_at,
          stale: parsed.expires_at <= nowIso,
          source: "agent-world",
          device: parsed.class === "emulators" ? (parsed.device ?? null) : null,
          need_bytes:
            parsed.class === "heavy-tmp-db" ? (parsed.need_bytes ?? DEFAULT_TMP_NEED_BYTES) : null,
        });
        continue;
      } catch {
        // Fall through to orphan handling per contract section 2.5.
      }
    }

    const orphanKey = parseOrphanLockDir(entry);
    if (orphanKey !== null) orphanCapacityKeys.push(orphanKey);
  }

  return { leases, orphanCapacityKeys };
}

/** The capacity key of `<class>__<slot>.lock` or `<class>__<encoded scope>__<slot>.lock`. */
function parseOrphanLockDir(dirName: string): string | null {
  const stem = dirName.slice(0, -".lock".length);
  const first = stem.indexOf("__");
  const last = stem.lastIndexOf("__");
  if (first === -1 || !/^\d+$/.test(stem.slice(last + 2))) return null;

  const leaseClass = stem.slice(0, first);
  if (first === last) return UNSCOPED_CLASSES.includes(leaseClass) ? leaseClass : null;
  if (!SCOPED_CLASSES.includes(leaseClass)) return null;
  try {
    // A scope can contain "__" itself.
    const scope = decodeURIComponent(stem.slice(first + 2, last));
    return REPO_PATTERN.test(scope) ? `${leaseClass}:${scope}` : null;
  } catch {
    return null;
  }
}

async function readEmuPoolLeases(
  emuPoolDir: string,
  nowIso: string,
  isPidAlive: (pid: number) => boolean,
): Promise<WorldLease[]> {
  const leasesRoot = join(emuPoolDir, "leases");
  const leases: WorldLease[] = [];
  for (const entry of await listDir(leasesRoot)) {
    const leasePath = join(leasesRoot, entry, "lease.json");
    if (!/^slot-\d+\.lock$/.test(entry) || !(await regularFileStat(leasePath))) continue;

    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(leasePath, "utf8"));
    } catch {
      continue;
    }
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;

    const slot = rec.slot;
    if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0) continue;

    const acquiredAt = normalizeIsoTimestamp(rec.acquiredAt);
    if (acquiredAt === null) continue;

    const heartbeatBase = normalizeIsoTimestamp(rec.lastHeartbeatAt) ?? acquiredAt;
    const ttlMs =
      typeof rec.ttlMs === "number" && Number.isFinite(rec.ttlMs) && rec.ttlMs > 0
        ? rec.ttlMs
        : DEFAULT_EMU_TTL_MS;
    const expiresAtMs = Date.parse(heartbeatBase) + ttlMs;
    if (!Number.isFinite(expiresAtMs)) continue;
    const expiresAt = new Date(expiresAtMs).toISOString();

    const holderPid = rec.holderPid;
    const pidDead =
      typeof holderPid === "number" &&
      Number.isInteger(holderPid) &&
      holderPid > 0 &&
      !isPidAlive(holderPid);

    leases.push({
      class: "emulators",
      scope: null,
      slot,
      // Long worktree names must never invalidate WorldSnapshot.
      owner: extractEmuOwner(rec.worktree).slice(0, MAX_OWNER_LENGTH),
      epic_id: null,
      acquired_at: acquiredAt,
      expires_at: expiresAt,
      stale: expiresAt <= nowIso || pidDead,
      source: "emu-pool",
      device: emuPoolDevice(rec),
      need_bytes: null,
    });
  }

  return leases;
}

/** Its serial, or the one that adb gives its port. */
function emuPoolDevice({ serial, port }: Record<string, unknown>): string | null {
  const device = serial ?? (Number.isInteger(port) ? `emulator-${port}` : null);
  return typeof device === "string" && EMULATOR_SERIAL_PATTERN.test(device) ? device : null;
}

function extractEmuOwner(worktree: unknown): string {
  if (typeof worktree !== "string") return "emu-pool";
  return basename(worktree.trim().replace(/[\\/]+$/, "")).trim() || "emu-pool";
}

/**
 * Two snapshots with the same key need no new message. Memory of a GPU moves all the time, and an agent
 * that waits asks again and again.
 */
export function worldStateKey(snapshot: WorldSnapshot): string {
  const { ts: _ts, gpus, waits, ...rest } = snapshot;
  const asked = waits.map(({ asked_at: _asked, expires_at: _expires, ...wait }) => wait);
  // Every number in `gpus` is in bytes.
  const rounded = JSON.stringify(gpus, (_, value) =>
    typeof value === "number" ? gpuSteps(value) : value,
  );
  return `${JSON.stringify(rest)}${JSON.stringify(asked)}${rounded}`;
}
