import { execFile } from "node:child_process";
import { readFile, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  LEASE_CLASSES,
  type LeaseClass,
  REPO_PATTERN,
  SCOPED_LEASE_CLASSES,
  type WorldGpu,
  type WorldLease,
  type WorldObserved,
  type WorldQuota,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import { leaseFileSchema, parse, worldSnapshotSchema } from "../src/shared/schemas.ts";
import { DEFAULT_LEASE_CAPACITIES } from "./config.ts";
import { listDir, regularDirStat, regularFileStat } from "./fs-util.ts";
import { gpuSteps, readGpus } from "./gpu.ts";
import { readObservedUsage } from "./observed.ts";

const SCOPED_CLASSES: readonly string[] = SCOPED_LEASE_CLASSES;
const UNSCOPED_CLASSES: readonly string[] = LEASE_CLASSES.filter(
  (leaseClass) => !SCOPED_CLASSES.includes(leaseClass),
);
const DEFAULT_EMU_TTL_MS = 30 * 60 * 1000;
const PG_ISREADY_TIMEOUT_MS = 1_500;
const MAX_OWNER_LENGTH = 100;

export type PostgresStatus = WorldSnapshot["postgres"];

export interface WorldReaderOptions {
  readonly leasesDir: string;
  /** `gpu/` next to `leasesDir` by default. */
  readonly gpuDir?: string;
  readonly emuPoolDir: string | null;
  readonly capacities?: Readonly<Record<LeaseClass, number>>;
  readonly quotaLedgerPaths?: readonly string[] | null;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly procDir?: string;
  readonly drmDir?: string;
  /** Without it, NVIDIA cards are not measured. */
  readonly nvidiaSmi?: string | null;
  readonly tmpPath?: string;
  readonly now?: () => number;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly checkPostgres?: () => Promise<PostgresStatus>;
  readonly readTmpUsage?: () => Promise<WorldSnapshot["tmp"]>;
  readonly readObserved?: () => Promise<WorldObserved[]>;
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

export async function defaultReadTmpUsage(tmpPath = "/tmp"): Promise<WorldSnapshot["tmp"]> {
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

/**
 * Discovers `<host-root>/state/quota-ledger.tsv` files across all supported harness roots
 * (OpenCode, Codex, Claude Code, Antigravity standalone + T3 Code Antigravity instances).
 */
export async function discoverQuotaLedgerPaths(
  homeDir: string,
  env: Readonly<Record<string, string | undefined>> = {},
): Promise<string[]> {
  const roots = new Set<string>([
    env.OPENCODE_CONFIG?.trim() || join(homeDir, ".config", "opencode"),
    env.CODEX_HOME?.trim() || join(homeDir, ".codex"),
    env.CLAUDE_CONFIG_DIR?.trim() || join(homeDir, ".claude"),
    env.ANTIGRAVITY_CONFIG?.trim() || join(homeDir, ".gemini", "config"),
  ]);

  const t3Userdata = env.T3_USERDATA_DIR?.trim() || join(homeDir, ".t3", "userdata");
  const agyProvidersDir = join(t3Userdata, "providers", "antigravity");
  for (const entry of await listDir(agyProvidersDir)) {
    roots.add(join(agyProvidersDir, entry, "config"));
  }

  return [...roots].sort().map((root) => join(root, "state", "quota-ledger.tsv"));
}

export async function readWorldSnapshot(options: WorldReaderOptions): Promise<WorldSnapshot> {
  const nowMs = (options.now ?? Date.now)();
  const ts = new Date(nowMs).toISOString();
  const capacities = options.capacities ?? DEFAULT_LEASE_CAPACITIES;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  const ledgerPaths =
    options.quotaLedgerPaths ??
    (options.homeDir ? await discoverQuotaLedgerPaths(options.homeDir, options.env) : []);

  const [agentWorldResult, emuLeases, tmp, postgres, quota, observed, gpus] = await Promise.all([
    readAgentWorldLeases(options.leasesDir, ts),
    options.emuPoolDir ? readEmuPoolLeases(options.emuPoolDir, ts, isPidAlive) : [],
    options.readTmpUsage ? options.readTmpUsage() : defaultReadTmpUsage(options.tmpPath),
    (options.checkPostgres ?? defaultCheckPostgres)(),
    readQuotaLedgers(ledgerPaths, ts),
    options.readObserved
      ? options.readObserved()
      : readObservedUsage({ procDir: options.procDir, now: options.now }),
    options.readGpus
      ? options.readGpus()
      : readGpus({
          gpuDir: options.gpuDir ?? join(options.leasesDir, "..", "gpu"),
          procDir: options.procDir ?? "/proc",
          drmDir: options.drmDir ?? "/sys/class/drm",
          nvidiaSmi: options.nvidiaSmi ?? null,
          homeDir: options.homeDir,
          now: options.now,
        }),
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
  const capacity = [...UNSCOPED_CLASSES, ...scopedKeys].map((key) => ({
    class: key,
    used: usedCounts.get(key) ?? 0,
    total: capacities[key.split(":", 1)[0] as LeaseClass],
  }));

  return parse(worldSnapshotSchema, { ts, leases, capacity, gpus, tmp, postgres, quota, observed });
}

function compareLeases(a: WorldLease, b: WorldLease): number {
  return (
    a.class.localeCompare(b.class) ||
    (a.scope ?? "").localeCompare(b.scope ?? "") ||
    a.slot - b.slot ||
    a.source.localeCompare(b.source)
  );
}

async function readAgentWorldLeases(
  leasesDir: string,
  nowIso: string,
): Promise<{ leases: WorldLease[]; orphanCapacityKeys: string[] }> {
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
    });
  }

  return leases;
}

function extractEmuOwner(worktree: unknown): string {
  if (typeof worktree !== "string") return "emu-pool";
  return basename(worktree.trim().replace(/[\\/]+$/, "")).trim() || "emu-pool";
}

async function readQuotaLedgers(paths: readonly string[], nowIso: string): Promise<WorldQuota[]> {
  const byPool = new Map<string, WorldQuota>();

  for (const filePath of paths) {
    if (!(await regularFileStat(filePath))) continue;
    const text = await readFile(filePath, "utf8").catch(() => "");

    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const cols = rawLine.split("\t");
      if (cols.length < 4) continue;
      const pool = cols[0]?.trim() ?? "";
      const provider = cols[1]?.trim() ?? "";
      if (!pool || !provider) continue;
      // Skip optional TSV header row.
      if (pool === "pool" && provider === "provider") continue;

      const exhaustedAt = normalizeIsoTimestamp(cols[2]?.trim());
      const retryAfter = normalizeIsoTimestamp(cols[3]?.trim());
      if (exhaustedAt === null || retryAfter === null) continue;

      // Format: pool, provider, exhausted_at, retry_after, source_role, note (or 5-col without role).
      const note =
        cols.length >= 6 ? cols.slice(5).join("\t").trim() : (cols[4]?.trim() ?? "");

      const existing = byPool.get(pool);
      if (!existing || retryAfter > existing.retry_after) {
        byPool.set(pool, {
          pool,
          provider,
          exhausted_at: exhaustedAt,
          retry_after: retryAfter,
          note,
          state: retryAfter <= nowIso ? "recovered" : "exhausted",
        });
      }
    }
  }

  return [...byPool.values()].sort((a, b) => a.pool.localeCompare(b.pool));
}

function normalizeIsoTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  const text = value.trim();
  // Require an explicit UTC indicator or ISO date-time so bare strings never parse as local dates.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(text)) {
    return null;
  }
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return null;
  // Verify calendar validity (e.g. reject 2026-02-30).
  const iso = new Date(ms).toISOString();
  if (text.endsWith("Z") && iso.slice(0, 10) !== text.slice(0, 10)) return null;
  return iso;
}

/** Two snapshots with the same key need no new message. Memory of a GPU moves all the time. */
export function worldStateKey(snapshot: WorldSnapshot): string {
  const { ts: _ts, gpus, ...rest } = snapshot;
  // Every number in `gpus` is in bytes.
  const rounded = JSON.stringify(gpus, (_, value) =>
    typeof value === "number" ? gpuSteps(value) : value,
  );
  return `${JSON.stringify(rest)}${rounded}`;
}
