import { isIP } from "node:net";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { LEASE_CLASSES, type LeaseClass } from "../src/shared/contracts.ts";
import { parseBoundedInt } from "./fs-util.ts";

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
  readonly gpuDir: string;
  readonly dbPath: string;
  readonly assetsDir: string;
  readonly emuPoolDir: string | null;
  readonly capacities: Readonly<Record<LeaseClass, number>>;
  readonly pollMs: number;
  readonly distDir: string;
  readonly drmDir: string;
  readonly procDir: string;
  /** The program that measures NVIDIA cards, or null to never run one. */
  readonly nvidiaSmi: string | null;
  readonly quotaLedgerPaths: readonly string[] | null;
  readonly homeDir: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

type Env = Readonly<Record<string, string | undefined>>;

export const DEFAULT_HOSTNAME = "127.0.0.1";
export const DEFAULT_PORT = 3030;
export const DEFAULT_POLL_MS = 1_000;

export const DEFAULT_LEASE_CAPACITIES: Readonly<Record<LeaseClass, number>> = {
  emulators: 3,
  "heavy-tmp-db": 2,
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

  const hostname = read("KAIBA_HOST") ?? DEFAULT_HOSTNAME;
  if (!LOOPBACK_HOSTS.has(hostname)) {
    throw new Error(`KAIBA_HOST must be loopback (127.0.0.1 or ::1), got "${hostname}"`);
  }

  const readInt = (name: string, fallback: number, min: number, max: number): number => {
    const value = parseBoundedInt(read(name) ?? String(fallback), min, max, 6);
    if (value === null) throw new Error(`${name} must be an integer from ${min} to ${max}`);
    return value;
  };
  const port = readInt("KAIBA_PORT", DEFAULT_PORT, 0, 65535);
  const pollMs = readInt("KAIBA_POLL_MS", DEFAULT_POLL_MS, 50, 60_000);

  const tailnetHost = read("KAIBA_TAILNET_HOST")?.toLowerCase() ?? null;
  if (tailnetHost && !HOSTNAME_RE.test(tailnetHost)) {
    throw new Error("KAIBA_TAILNET_HOST must be a bare hostname, without scheme, port or path");
  }

  const tailnetIp = read("KAIBA_TAILNET_IP");
  if (tailnetIp && isIP(tailnetIp) === 0) {
    throw new Error("KAIBA_TAILNET_IP must be a valid IPv4 or IPv6 address");
  }

  const homeDir = read("HOME") ?? homedir();
  const xdgState = read("XDG_STATE_HOME");
  const stateBase = xdgState && isAbsolute(xdgState) ? xdgState : join(homeDir, ".local", "state");

  const agentWorldDir = resolvePath(read("KAIBA_AGENT_WORLD_DIR") ?? read("AGENT_WORLD_DIR"), join(stateBase, "agent-world"));
  const registryDir = resolvePath(read("KAIBA_REGISTRY_DIR"), join(agentWorldDir, "registry"));
  const leasesDir = resolvePath(read("KAIBA_LEASES_DIR"), join(agentWorldDir, "leases"));
  const gpuDir = resolvePath(read("KAIBA_GPU_DIR"), join(agentWorldDir, "gpu"));
  const dbPath = resolvePath(read("KAIBA_DB_PATH"), join(agentWorldDir, "kaiba", "kaiba.sqlite"));
  const assetsDir = resolvePath(read("KAIBA_ASSETS_DIR"), join(agentWorldDir, "kaiba", "assets"));
  const emuPoolRaw = read("AGENT_WORLD_EMU_POOL_DIR");
  const emuPoolDir = emuPoolRaw ? resolve(emuPoolRaw) : null;
  const distDir = resolvePath(read("KAIBA_DIST_DIR"), resolve(import.meta.dirname, "../dist"));
  const drmDir = resolvePath(read("KAIBA_DRM_DIR"), "/sys/class/drm");
  const procDir = resolvePath(read("KAIBA_PROC_DIR"), "/proc");
  // With another proc directory, the processes of this machine must not get in.
  const nvidiaSmi = read("KAIBA_NVIDIA_SMI") ?? (procDir === "/proc" ? "nvidia-smi" : null);

  const quotaEnv = env.KAIBA_QUOTA_LEDGERS;
  const quotaLedgerPaths =
    quotaEnv?.split(":").map((entry) => entry.trim()).filter(Boolean) ?? null;

  const capacities = Object.fromEntries(
    LEASE_CLASSES.map((leaseClass) => [
      leaseClass,
      readInt(leaseCapEnvName(leaseClass), DEFAULT_LEASE_CAPACITIES[leaseClass], 1, 10_000),
    ]),
  ) as Record<LeaseClass, number>;

  return {
    hostname,
    port,
    tailnetHost,
    tailnetIp,
    agentWorldDir,
    registryDir,
    leasesDir,
    gpuDir,
    dbPath,
    assetsDir,
    emuPoolDir,
    capacities,
    pollMs,
    distDir,
    drmDir,
    procDir,
    nvidiaSmi,
    quotaLedgerPaths,
    homeDir,
    env,
  };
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
