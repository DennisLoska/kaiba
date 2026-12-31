import { execFile } from "node:child_process";
import { lstat, readdir, readFile, statfs } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  LEASE_CLASSES,
  type LeaseClass,
  REPO_PATTERN,
  type WorldLease,
  type WorldQuota,
  type WorldSnapshot,
} from "../src/shared/contracts.ts";
import { leaseFileSchema, parse, worldSnapshotSchema } from "../src/shared/schemas.ts";
import { DEFAULT_LEASE_CAPACITIES } from "./config.ts";

const UNSCOPED_CLASSES: readonly LeaseClass[] = ["emulators", "heavy-tmp-db", "gpu-lmstudio"];
const SCOPED_CLASSES = new Set<LeaseClass>(["repo-release", "repo-migration"]);
const DEFAULT_EMU_TTL_MS = 30 * 60 * 1000;
const PG_ISREADY_TIMEOUT_MS = 1_500;
const MAX_OWNER_LENGTH = 100;

export type PostgresStatus = WorldSnapshot["postgres"];

export interface WorldReaderOptions {
  readonly leasesDir: string;
  readonly emuPoolDir: string | null;
  readonly capacities?: Readonly<Record<LeaseClass, number>>;
  readonly quotaLedgerPaths?: readonly string[] | null;
  readonly homeDir?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly tmpPath?: string;
  readonly now?: () => number;
  readonly isPidAlive?: (pid: number) => boolean;
  readonly checkPostgres?: () => Promise<PostgresStatus>;
  readonly readTmpUsage?: () => Promise<WorldSnapshot["tmp"]>;
}

export function defaultIsPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists but belongs to another user.
    return code === "EPERM";
  }
}

export function defaultCheckPostgres(): Promise<PostgresStatus> {
  return new Promise((resolve) => {
    execFile(
      "pg_isready",
      ["-q"],
      { shell: false, timeout: PG_ISREADY_TIMEOUT_MS, maxBuffer: 16 * 1024 },
      (error) => {
        if (!error) {
          resolve("accepting");
          return;
        }
        const err = error as { code?: unknown; killed?: boolean };
        if (err.killed) {
          resolve("unknown");
          return;
        }
        if (err.code === 1) {
          resolve("rejecting");
          return;
        }
        if (err.code === 2) {
          resolve("no-response");
          return;
        }
        // Exit 3, ENOENT, or any unknown error maps to "unknown".
        resolve("unknown");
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
    const usedPercent = Math.round((usedBytes / totalBytes) * 1000) / 10;
    return {
      total_bytes: totalBytes,
      used_bytes: usedBytes,
      used_percent: usedPercent,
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
  try {
    const entries = await readdir(agyProvidersDir);
    for (const entry of entries) {
      roots.add(join(agyProvidersDir, entry, "config"));
    }
  } catch {
    // No T3 userdata instances present.
  }

  return [...roots].sort().map((root) => join(root, "state", "quota-ledger.tsv"));
}

export async function readWorldSnapshot(options: WorldReaderOptions): Promise<WorldSnapshot> {
  const nowMs = (options.now ?? Date.now)();
  const ts = new Date(nowMs).toISOString();
  const capacities = options.capacities ?? DEFAULT_LEASE_CAPACITIES;
  const isPidAlive = options.isPidAlive ?? defaultIsPidAlive;

  const ledgerPaths =
    options.quotaLedgerPaths !== undefined && options.quotaLedgerPaths !== null
      ? [...options.quotaLedgerPaths]
      : options.homeDir
        ? await discoverQuotaLedgerPaths(options.homeDir, options.env)
        : [];

  const [agentWorldResult, emuLeases, tmp, postgres, quota] = await Promise.all([
    readAgentWorldLeases(options.leasesDir, ts),
    options.emuPoolDir ? readEmuPoolLeases(options.emuPoolDir, ts, isPidAlive) : Promise.resolve([]),
    options.readTmpUsage ? options.readTmpUsage() : defaultReadTmpUsage(options.tmpPath ?? "/tmp"),
    (options.checkPostgres ?? defaultCheckPostgres)(),
    readQuotaLedgers(ledgerPaths, ts),
  ]);

  const leases = [...agentWorldResult.leases, ...emuLeases].sort(compareLeases);

  // Track used count per capacity key: `<class>` or `<class>:<scope>`.
  const usedCounts = new Map<string, number>();
  const incUsed = (key: string) => usedCounts.set(key, (usedCounts.get(key) ?? 0) + 1);

  // Stale agent-world leases still occupy their slots until reaped.
  for (const lease of agentWorldResult.leases) {
    incUsed(capacityKey(lease.class, lease.scope));
  }
  // Orphan .lock directories without a valid lease.json count in capacity only.
  for (const orphanKey of agentWorldResult.orphanCapacityKeys) {
    incUsed(orphanKey);
  }
  // Live emu-pool leases count as used emulators; stale ones do not.
  for (const lease of emuLeases) {
    if (!lease.stale) incUsed("emulators");
  }

  const capacity: WorldSnapshot["capacity"] = [];
  for (const leaseClass of UNSCOPED_CLASSES) {
    capacity.push({
      class: leaseClass,
      used: usedCounts.get(leaseClass) ?? 0,
      total: capacities[leaseClass],
    });
  }

  const scopedKeys = [...usedCounts.keys()]
    .filter((key) => key.includes(":"))
    .sort((a, b) => a.localeCompare(b));
  for (const key of scopedKeys) {
    const leaseClass = key.slice(0, key.indexOf(":")) as LeaseClass;
    capacity.push({
      class: key,
      used: usedCounts.get(key) ?? 0,
      total: capacities[leaseClass],
    });
  }

  return parse(worldSnapshotSchema, {
    ts,
    leases,
    capacity,
    tmp,
    postgres,
    quota,
  });
}

function capacityKey(leaseClass: LeaseClass, scope: string | null): string {
  return scope === null ? leaseClass : `${leaseClass}:${scope}`;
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
  let entries: string[];
  try {
    entries = (await readdir(leasesDir)).sort();
  } catch {
    return { leases: [], orphanCapacityKeys: [] };
  }

  const leases: WorldLease[] = [];
  const orphanCapacityKeys: string[] = [];

  for (const entry of entries) {
    if (!entry.endsWith(".lock")) continue;
    const dirPath = join(leasesDir, entry);
    const dirStat = await safeLstat(dirPath);
    if (!dirStat || !dirStat.isDirectory()) continue;

    const leasePath = join(dirPath, "lease.json");
    const fileStat = await safeLstat(leasePath);
    if (fileStat && fileStat.isFile()) {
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

function parseOrphanLockDir(dirName: string): string | null {
  if (!dirName.endsWith(".lock")) return null;
  const stem = dirName.slice(0, -".lock".length);
  const parts = stem.split("__");
  if (parts.length === 2) {
    const [cls, slotText] = parts;
    if (
      cls &&
      (UNSCOPED_CLASSES as readonly string[]).includes(cls) &&
      slotText !== undefined &&
      /^\d+$/.test(slotText)
    ) {
      return cls;
    }
    return null;
  }
  if (parts.length === 3) {
    const [cls, encodedScope, slotText] = parts;
    if (
      cls &&
      SCOPED_CLASSES.has(cls as LeaseClass) &&
      encodedScope &&
      slotText !== undefined &&
      /^\d+$/.test(slotText)
    ) {
      try {
        const scope = decodeURIComponent(encodedScope);
        if (REPO_PATTERN.test(scope)) return `${cls}:${scope}`;
      } catch {
        return null;
      }
    }
  }
  return null;
}

async function readEmuPoolLeases(
  emuPoolDir: string,
  nowIso: string,
  isPidAlive: (pid: number) => boolean,
): Promise<WorldLease[]> {
  const leasesRoot = join(emuPoolDir, "leases");
  let entries: string[];
  try {
    entries = (await readdir(leasesRoot)).sort();
  } catch {
    return [];
  }

  const leases: WorldLease[] = [];
  for (const entry of entries) {
    if (!/^slot-\d+\.lock$/.test(entry)) continue;
    const leasePath = join(leasesRoot, entry, "lease.json");
    const fileStat = await safeLstat(leasePath);
    if (!fileStat || !fileStat.isFile()) continue;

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

    const rawOwner = extractEmuOwner(rec.worktree);
    // Truncate to <= 100 chars so long worktree names never invalidate WorldSnapshot.
    const owner = rawOwner.slice(0, MAX_OWNER_LENGTH) || "emu-pool";

    const holderPid = rec.holderPid;
    const pidDead =
      typeof holderPid === "number" &&
      Number.isInteger(holderPid) &&
      holderPid > 0 &&
      !isPidAlive(holderPid);
    const stale = expiresAt <= nowIso || pidDead;

    leases.push({
      class: "emulators",
      scope: null,
      slot,
      owner,
      epic_id: null,
      acquired_at: acquiredAt,
      expires_at: expiresAt,
      stale,
      source: "emu-pool",
    });
  }

  return leases;
}

function extractEmuOwner(worktree: unknown): string {
  if (typeof worktree !== "string") return "emu-pool";
  const trimmed = worktree.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "emu-pool";
  const segment = basename(trimmed).trim();
  return segment || "emu-pool";
}

async function readQuotaLedgers(paths: readonly string[], nowIso: string): Promise<WorldQuota[]> {
  const byPool = new Map<string, WorldQuota>();

  for (const filePath of paths) {
    const fileStat = await safeLstat(filePath);
    if (!fileStat || !fileStat.isFile()) continue;

    let text: string;
    try {
      text = await readFile(filePath, "utf8");
    } catch {
      continue;
    }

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

      const state: WorldQuota["state"] = retryAfter <= nowIso ? "recovered" : "exhausted";
      const existing = byPool.get(pool);
      if (!existing || retryAfter > existing.retry_after) {
        byPool.set(pool, {
          pool,
          provider,
          exhausted_at: exhaustedAt,
          retry_after: retryAfter,
          note,
          state,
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

async function safeLstat(filePath: string) {
  try {
    const stat = await lstat(filePath);
    if (stat.isSymbolicLink()) return null;
    return stat;
  } catch {
    return null;
  }
}

export function worldStateKey(snapshot: WorldSnapshot): string {
  const { ts: _ts, ...rest } = snapshot;
  return JSON.stringify(rest);
}

export { LEASE_CLASSES };
