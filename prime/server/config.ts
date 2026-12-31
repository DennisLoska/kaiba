import { isIP } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { LEASE_CLASSES, type LeaseClass } from "../src/shared/contracts.ts";

export interface TailnetAddress {
  readonly tailnetHost: string | null;
  readonly tailnetIp: string | null;
}

/** The only module in server/ that reads process.env. */
export interface Config extends TailnetAddress {
  readonly hostname: string;
  readonly port: number;
  readonly agentWorldDir: string;
  readonly registryDir: string;
  readonly leasesDir: string;
  readonly dbPath: string;
  readonly assetsDir: string;
  readonly emuPoolDir: string | null;
  readonly capacities: Readonly<Record<LeaseClass, number>>;
  readonly pollMs: number;
  readonly distDir: string;
  readonly drmDir: string;
  readonly quotaLedgerPaths: readonly string[] | null;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

type Env = Readonly<Record<string, string | undefined>>;

export const DEFAULT_HOSTNAME = "127.0.0.1";
export const DEFAULT_PORT = 3030;
export const DEFAULT_POLL_MS = 1_000;

export const DEFAULT_LEASE_CAPACITIES: Readonly<Record<LeaseClass, number>> = {
  emulators: 2,
  "heavy-tmp-db": 2,
  "gpu-lmstudio": 1,
  "repo-release": 1,
  "repo-migration": 1,
};

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1"]);
const HOSTNAME_RE =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

export function leaseCapEnvName(leaseClass: LeaseClass): string {
  return `AGENT_WORLD_CAP_${leaseClass.toUpperCase().replaceAll("-", "_")}`;
}

/** Throws on malformed values so misconfiguration fails fast instead of silently widening access. */
export function loadConfig(env: Env = process.env): Config {
  const read = (name: string): string | null => env[name]?.trim() || null;

  const hostname = read("PRIME_HOST") ?? DEFAULT_HOSTNAME;
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(`PRIME_HOST must be loopback (127.0.0.1 or ::1), got "${hostname}"`);
  }

  const port = readInt(read("PRIME_PORT"), "PRIME_PORT", DEFAULT_PORT, 0, 65535);
  const pollMs = readInt(read("PRIME_POLL_MS"), "PRIME_POLL_MS", DEFAULT_POLL_MS, 50, 60_000);

  const tailnetHost = read("PRIME_TAILNET_HOST")?.toLowerCase() ?? null;
  if (tailnetHost && !HOSTNAME_RE.test(tailnetHost)) {
    throw new Error("PRIME_TAILNET_HOST must be a bare hostname, without scheme, port or path");
  }

  const tailnetIp = read("PRIME_TAILNET_IP");
  if (tailnetIp && isIP(tailnetIp) === 0) {
    throw new Error("PRIME_TAILNET_IP must be a valid IPv4 or IPv6 address");
  }

  const homeDir = read("HOME") ?? homedir();
  const xdgState = read("XDG_STATE_HOME");
  const stateBase = xdgState && isAbsolute(xdgState) ? xdgState : join(homeDir, ".local", "state");

  const agentWorldDir = resolvePath(read("PRIME_AGENT_WORLD_DIR") ?? read("AGENT_WORLD_DIR"), join(stateBase, "agent-world"));
  const registryDir = resolvePath(read("PRIME_REGISTRY_DIR"), join(agentWorldDir, "registry"));
  const leasesDir = resolvePath(read("PRIME_LEASES_DIR"), join(agentWorldDir, "leases"));
  const dbPath = resolvePath(read("PRIME_DB_PATH"), join(agentWorldDir, "prime", "prime.sqlite"));
  const assetsDir = resolvePath(read("PRIME_ASSETS_DIR"), join(agentWorldDir, "prime", "assets"));
  const emuPoolRaw = read("AGENT_WORLD_EMU_POOL_DIR");
  const emuPoolDir = emuPoolRaw ? resolve(emuPoolRaw) : null;
  const distDir = resolvePath(read("PRIME_DIST_DIR"), resolve(import.meta.dirname, "../dist"));
  const drmDir = resolvePath(read("PRIME_DRM_DIR"), "/sys/class/drm");

  const quotaEnv = env.PRIME_QUOTA_LEDGERS;
  const quotaLedgerPaths =
    quotaEnv === undefined
      ? null
      : quotaEnv
          .split(":")
          .map((entry) => entry.trim())
          .filter(Boolean);

  const capacities = Object.fromEntries(
    LEASE_CLASSES.map((leaseClass) => {
      const envName = leaseCapEnvName(leaseClass);
      const raw = read(envName);
      const cap = readInt(raw, envName, DEFAULT_LEASE_CAPACITIES[leaseClass], 1, 10_000);
      return [leaseClass, cap];
    }),
  ) as Record<LeaseClass, number>;

  return {
    hostname,
    port,
    tailnetHost,
    tailnetIp,
    agentWorldDir,
    registryDir,
    leasesDir,
    dbPath,
    assetsDir,
    emuPoolDir,
    capacities,
    pollMs,
    distDir,
    drmDir,
    quotaLedgerPaths,
    homeDir,
    env,
  };
}

function readInt(
  raw: string | null,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const value = raw ?? String(fallback);
  if (!/^\d{1,6}$/.test(value)) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`${name} must be an integer from ${min} to ${max}`);
  }
  return num;
}

function resolvePath(raw: string | null, fallback: string): string {
  if (!raw) return fallback;
  if (raw === ":memory:") return raw;
  return resolve(raw);
}

/** Hostnames (without port, lowercase; IPv6 bracketed) allowed in the Host header. */
export function allowedHosts(address: TailnetAddress): ReadonlySet<string> {
  const hosts = ["127.0.0.1", "localhost", "[::1]"];
  if (address.tailnetHost) hosts.push(address.tailnetHost.toLowerCase());
  if (address.tailnetIp) {
    const ip = address.tailnetIp.toLowerCase();
    hosts.push(ip.includes(":") && !ip.startsWith("[") ? `[${ip}]` : ip);
  }
  return new Set(hosts);
}
