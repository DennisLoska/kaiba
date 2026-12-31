import { open, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { WorldQuota, WorldUsageWindow } from "../src/shared/contracts.ts";
import {
  cachedFor,
  ledgerFileStat,
  listDir,
  MAX_HARNESS_FILE_BYTES,
  normalizeIsoTimestamp,
  regularDirStat,
  regularFileStat,
} from "./fs-util.ts";

type Env = Readonly<Record<string, string | undefined>>;

/** How long a pool that is back says so, before it is only `available`. */
const RECOVERED_VISIBLE_MS = 60 * 60 * 1000;

const POOL_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const PROVIDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const MODELS_PATTERN = /^[A-Za-z0-9*][A-Za-z0-9._/*-]*$/;
const RUNGS: readonly string[] = ["primary", "fallback", "last-resort"];
/** The installer still accepts rows of this role, but nothing uses them. */
const RETIRED_ROLE = "reviewer-esc";

const CODEX_PROVIDER = "codex";
/** The limits of the whole account. Other IDs measure something else. */
const CODEX_LIMIT_ID = "codex";
const USAGE_CACHE_TTL_MS = 60_000;
const MAX_ROLLOUT_DAYS = 14;
const MAX_ROLLOUTS = 10;
const ROLLOUT_TAIL_BYTES = 256 * 1024;
/** The year 5138 in seconds. A later time has no four-digit year. */
const MAX_EPOCH_SECONDS = 99_999_999_999;

export interface ConfiguredPool {
  readonly pool: string;
  readonly provider: string;
}

/**
 * Discovers `<host-root>/state/quota-ledger.tsv` files across all supported harness roots
 * (OpenCode, Codex, Claude Code, Antigravity standalone + T3 Code Antigravity instances).
 */
export async function discoverQuotaLedgerPaths(homeDir: string, env: Env = {}): Promise<string[]> {
  const roots = new Set<string>([
    env.OPENCODE_CONFIG?.trim() || join(homeDir, ".config", "opencode"),
    codexHome(homeDir, env),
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

function codexHome(homeDir: string, env: Env): string {
  return env.CODEX_HOME?.trim() || join(homeDir, ".codex");
}

/** Every pool that a `PROVIDERS.md` names or a ledger still reports, sorted by name. */
export async function readQuota(options: {
  /** `PROVIDERS.md` is read from the harness root of each ledger. */
  readonly ledgerPaths: readonly string[];
  readonly nowMs: number;
  /** Without it, no pool has `usage`. */
  readonly homeDir?: string;
  readonly env?: Env;
}): Promise<WorldQuota[]> {
  const { ledgerPaths, nowMs, homeDir, env = {} } = options;
  const [configured, ledger] = await Promise.all([
    readConfiguredPools(ledgerPaths),
    readLedgers(ledgerPaths, nowMs),
  ]);

  const byPool = new Map(ledger.map((row) => [row.pool, row]));
  for (const { pool, provider } of configured) {
    if (byPool.has(pool)) continue;
    byPool.set(pool, {
      pool,
      provider,
      exhausted_at: null,
      retry_after: null,
      note: "",
      state: "available",
    });
  }
  const quota = [...byPool.values()].sort((a, b) => a.pool.localeCompare(b.pool));

  if (homeDir && quota.some(({ provider }) => provider === CODEX_PROVIDER)) {
    const usage = await readCodexUsage(join(codexHome(homeDir, env), "sessions"), nowMs);
    if (usage.length > 0) {
      return quota.map((row) => (row.provider === CODEX_PROVIDER ? { ...row, usage } : row));
    }
  }
  return quota;
}

async function readLedgers(paths: readonly string[], nowMs: number): Promise<WorldQuota[]> {
  const byPool = new Map<string, WorldQuota & { retry_after: string }>();
  const nowIso = new Date(nowMs).toISOString();

  for (const filePath of paths) {
    if (!(await ledgerFileStat(filePath))) continue;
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

  // Only a dispatch removes a row from the ledger, which can be days after the pool is back.
  return [...byPool.values()].filter(
    ({ retry_after }) => Date.parse(retry_after) + RECOVERED_VISIBLE_MS > nowMs,
  );
}

async function readConfiguredPools(ledgerPaths: readonly string[]): Promise<ConfiguredPool[]> {
  const roots = new Set(ledgerPaths.map((path) => dirname(dirname(path))));
  const pools = await Promise.all(
    [...roots].map(async (root) => {
      const path = join(root, "PROVIDERS.md");
      const stat = await regularFileStat(path);
      if (!stat || stat.size > MAX_HARNESS_FILE_BYTES) return [];
      return parseConfiguredPools(await readFile(path, "utf8").catch(() => ""));
    }),
  );
  return pools.flat();
}

/**
 * The pools of a `PROVIDERS.md`, by the rules of `install.sh`: the rows of `## Quota pools`, and
 * `<provider>/<model>` for a rung that no row matches. It skips a malformed row, as only the
 * installer has to reject it.
 */
export function parseConfiguredPools(markdown: string): ConfiguredPool[] {
  const pools: { pool: string; provider: string; models: string }[] = [];
  const rungs: { provider: string; model: string }[] = [];
  let fenced = false;
  let section = "roles";

  for (const rawLine of markdown.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("```")) fenced = !fenced;
    if (fenced) continue;

    const heading = /^##\s+(.*)$/.exec(rawLine)?.[1];
    if (heading !== undefined) {
      section =
        /^(Quota pools|Backup ladder|Single-provider review|Project management)(?:\s|$)/.exec(
          heading,
        )?.[1] ?? "roles";
      continue;
    }
    if (!line.startsWith("|") || !line.endsWith("|")) continue;
    const cells = line.slice(1, -1).split("|").map((cell) => cell.trim());

    if (section === "Quota pools" && cells.length === 6) {
      const [pool = "", provider = "", models = "", window = ""] = cells;
      if (
        POOL_PATTERN.test(pool) &&
        PROVIDER_PATTERN.test(provider) &&
        MODELS_PATTERN.test(models) &&
        /^[1-9]\d*(?:h|d|w|mo)$/.test(window)
      ) {
        pools.push({ pool, provider, models });
      }
    } else if (section === "roles" && cells.length === 7) {
      const [role = "", rung = "", provider = "", model = ""] = cells;
      if (
        role !== RETIRED_ROLE &&
        RUNGS.includes(rung) &&
        PROVIDER_PATTERN.test(provider) &&
        MODEL_PATTERN.test(model)
      ) {
        rungs.push({ provider, model });
      }
    }
  }

  const byName = new Map<string, ConfiguredPool>();
  const add = (pool: string, provider: string) => {
    if (!byName.has(pool)) byName.set(pool, { pool, provider });
  };
  for (const { pool, provider } of pools) add(pool, provider);
  for (const { provider, model } of rungs) {
    const hasPool = pools.some(
      (pool) => pool.provider === provider && matchesGlob(pool.models, model),
    );
    if (!hasPool) add(`${provider}/${model}`, provider);
  }
  return [...byName.values()];
}

/** `*` matches any text. This takes linear time, also for a pattern with many of them. */
function matchesGlob(pattern: string, text: string): boolean {
  const [head = "", ...rest] = pattern.split("*");
  const tail = rest.pop();
  if (tail === undefined) return pattern === text;
  if (!text.startsWith(head)) return false;
  let from = head.length;
  for (const part of rest) {
    const index = text.indexOf(part, from);
    if (index === -1) return false;
    from = index + part.length;
  }
  return text.length - tail.length >= from && text.endsWith(tail);
}

/**
 * The limits that Codex last reported, without a window that has reset since. The cache also keeps
 * a busy session from changing the snapshot on every poll.
 */
async function readCodexUsage(sessionsDir: string, nowMs: number): Promise<WorldUsageWindow[]> {
  const windows = await cachedCodexUsage(sessionsDir, nowMs);
  return windows.filter(({ resets_at }) => Date.parse(resets_at) > nowMs);
}

const cachedCodexUsage = cachedFor(USAGE_CACHE_TTL_MS, probeCodexUsage);

async function probeCodexUsage(sessionsDir: string): Promise<WorldUsageWindow[]> {
  let latest: CodexReading | null = null;
  for (const { path, mtimeMs } of await recentRollouts(sessionsDir)) {
    // Nothing in this file or in the older ones after it can be newer.
    if (latest && mtimeMs < latest.at) break;
    const reading = lastCodexReading(await readTail(path));
    if (reading && (!latest || reading.at > latest.at)) latest = reading;
  }
  return latest?.windows ?? [];
}

/** The rollouts below `<year>/<month>/<day>/` of the latest days, last written first. */
async function recentRollouts(sessionsDir: string): Promise<{ path: string; mtimeMs: number }[]> {
  let days = [sessionsDir];
  for (const digits of [/^\d{4}$/, /^\d\d$/, /^\d\d$/]) {
    const below: string[] = [];
    for (const parent of days) {
      for (const name of (await listDir(parent)).reverse()) {
        const path = join(parent, name);
        if (digits.test(name) && (await regularDirStat(path))) below.push(path);
      }
    }
    days = below.slice(0, MAX_ROLLOUT_DAYS);
  }

  const rollouts: { path: string; mtimeMs: number }[] = [];
  for (const day of days) {
    for (const name of await listDir(day)) {
      if (!/^rollout-.*\.jsonl$/.test(name)) continue;
      const path = join(day, name);
      const stat = await regularFileStat(path);
      if (stat) rollouts.push({ path, mtimeMs: stat.mtimeMs });
    }
  }
  return rollouts.sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, MAX_ROLLOUTS);
}

async function readTail(path: string): Promise<string> {
  const file = await open(path, "r").catch(() => null);
  if (!file) return "";
  try {
    const { size } = await file.stat();
    const length = Math.min(size, ROLLOUT_TAIL_BYTES);
    const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, size - length);
    return buffer.toString("utf8", 0, bytesRead);
  } catch {
    return "";
  } finally {
    await file.close();
  }
}

interface CodexReading {
  readonly at: number;
  readonly windows: WorldUsageWindow[];
}

/** A rollout holds a whole conversation. Only the `rate_limits` of its token counts leave this function. */
function lastCodexReading(tail: string): CodexReading | null {
  for (const line of tail.split("\n").reverse()) {
    if (!line.includes('"rate_limits"')) continue;
    let entry: Record<string, unknown> | null;
    try {
      entry = record(JSON.parse(line));
    } catch {
      // The tail can start and end inside a line.
      continue;
    }
    const payload = record(entry?.payload);
    // A message can quote a token count, so the text of the line proves nothing.
    if (entry?.type !== "event_msg" || payload?.type !== "token_count") continue;
    const limits = record(payload.rate_limits);
    if (!limits || (limits.limit_id ?? CODEX_LIMIT_ID) !== CODEX_LIMIT_ID) continue;
    const at = normalizeIsoTimestamp(entry.timestamp);
    const windows = [limits.primary, limits.secondary].flatMap(toUsageWindow);
    if (at !== null && windows.length > 0) return { at: Date.parse(at), windows };
  }
  return null;
}

function toUsageWindow(value: unknown): WorldUsageWindow[] {
  const window = record(value);
  if (!window) return [];
  const { used_percent: used, window_minutes: minutes, resets_at: resetsAt } = window;
  if (typeof used !== "number" || !Number.isFinite(used) || used < 0) return [];
  if (typeof minutes !== "number" || !Number.isSafeInteger(minutes) || minutes < 1) return [];
  if (typeof resetsAt !== "number" || !(resetsAt > 0 && resetsAt <= MAX_EPOCH_SECONDS)) return [];
  return [
    {
      used_percent: used,
      window_minutes: minutes,
      resets_at: new Date(resetsAt * 1000).toISOString(),
    },
  ];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
