import { existsSync } from "node:fs";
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
  readonly waitsDir: string;
  readonly cpuDir: string;
  readonly dbPath: string;
  readonly assetsDir: string;
  /** Files that the user attached to messages for agents. */
  readonly uploadsDir: string;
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
  /** Tailscale logins that can send messages to agents from another device. Nobody by default. */
  readonly operators: readonly string[];
  readonly sessionRoots: SessionRoots;
  readonly ai: AiConfig;
  readonly waits: WaitConfig;
  /**
   * The `epic-gate` of this checkout, which follows what Kaiba starts and ends what is left of it. Null where
   * it cannot do that, or looks at another `agent-world` than Kaiba.
   */
  readonly epicGate: string | null;
  readonly sweep: SweepConfig;
  /** Whether Kaiba asks GitHub, through `gh`, about the pull requests and issues of its epics. */
  readonly github: boolean;
}

/**
 * The names of Kaiba for the keys of the chat. They differ from the usual ones, so a key for the chat
 * never changes how an agent that Kaiba starts is billed.
 */
const AI_KEYS = {
  anthropic: "KAIBA_ANTHROPIC_API_KEY",
  openai: "KAIBA_OPENAI_API_KEY",
  gemini: "KAIBA_GEMINI_API_KEY",
  "opencode-go": "KAIBA_OPENCODE_GO_API_KEY",
} as const;
export type AiKeyProvider = keyof typeof AI_KEYS;
export const AI_KEY_NAMES: readonly string[] = Object.values(AI_KEYS);

export interface AiConfig {
  /** Only the server uses them. They are not in `Config.env`, which programs inherit. */
  readonly keys: Readonly<Partial<Record<AiKeyProvider, string>>>;
  /** Set when OpenCode Go may use the login of OpenCode. */
  readonly openCodeAuthPath?: string;
  /** A local model. It needs no key. */
  readonly lmstudioModel?: string;
}

export interface WaitConfig {
  readonly warnMs: number;
  readonly stuckMs: number;
  /** Between two readings of the host. */
  readonly pollMs: number;
  /** Whether Kaiba sends messages to stuck agents by itself. */
  readonly autoMessage: boolean;
}

export interface SweepConfig {
  /** Between the end of a sweep and the start of the next one. */
  readonly intervalMs: number;
  /** Only says what it would end. */
  readonly dryRun: boolean;
}

/** The data folder of each provider. Kaiba reads sessions from nowhere else. */
export interface SessionRoots {
  readonly claudeAgent: string;
  readonly codex: string;
  readonly opencode: string;
  readonly antigravity: string;
  /** Null unless `KAIBA_T3_SESSIONS` is 1, or is `auto` and T3 Code has a database here. */
  readonly t3code: string | null;
}

/** The database of T3 Code in its data folder. */
export const T3_DATABASE = "statev2.sqlite";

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

const LAUNCH_ENV = Symbol.for("kaiba.launchEnv");

/**
 * The environment that Kaiba was started with. It takes the keys out of `process.env`, because some
 * probes start a program with that. A hot reload of `bun --hot` still gets them from the first call.
 */
export function launchEnv(): Env {
  const store = globalThis as Record<symbol, Env | undefined>;
  const env = (store[LAUNCH_ENV] ??= { ...process.env });
  for (const name of AI_KEY_NAMES) delete process.env[name];
  return env;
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
  const waitsDir = resolvePath(read("KAIBA_WAITS_DIR"), join(agentWorldDir, "waits"));
  const cpuDir = resolvePath(read("KAIBA_CPU_DIR"), join(agentWorldDir, "cpu"));
  const dbPath = resolvePath(read("KAIBA_DB_PATH"), join(agentWorldDir, "kaiba", "kaiba.sqlite"));
  const assetsDir = resolvePath(read("KAIBA_ASSETS_DIR"), join(agentWorldDir, "kaiba", "assets"));
  const uploadsDir = resolvePath(read("KAIBA_UPLOADS_DIR"), join(agentWorldDir, "kaiba", "uploads"));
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

  // Tailscale names a user by an address, such as alice@example.com or bob@github.
  const operators = (read("KAIBA_OPERATORS") ?? "").split(",").map((login) => login.trim()).filter(Boolean);
  for (const login of operators) {
    if (!/^[^\s@]+@[^\s@]+$/.test(login)) {
      throw new Error("KAIBA_OPERATORS must be Tailscale logins like alice@example.com, separated by commas");
    }
  }

  const waits: WaitConfig = {
    warnMs: readInt("KAIBA_WAIT_WARN_MINUTES", 20, 1, 10_000) * 60_000,
    stuckMs: readInt("KAIBA_WAIT_STUCK_MINUTES", 60, 1, 10_000) * 60_000,
    pollMs: readInt("KAIBA_WAIT_POLL_MS", 30_000, 50, 600_000),
    autoMessage: readInt("KAIBA_WAIT_AUTO_MESSAGE", 0, 0, 1) === 1,
  };
  if (waits.warnMs >= waits.stuckMs) {
    throw new Error("KAIBA_WAIT_WARN_MINUTES must be less than KAIBA_WAIT_STUCK_MINUTES");
  }

  const sweepMode = read("KAIBA_SWEEP") ?? "on";
  if (!["on", "dry-run"].includes(sweepMode)) throw new Error("KAIBA_SWEEP must be on or dry-run");
  const sweep: SweepConfig = {
    intervalMs: readInt("KAIBA_SWEEP_SECONDS", 60, 1, 86_400) * 1_000,
    dryRun: sweepMode === "dry-run",
  };

  const readSwitch = (name: string): boolean => {
    const value = read(name) ?? "0";
    if (value !== "0" && value !== "1") throw new Error(`${name} must be 0 or 1`);
    return value === "1";
  };
  const t3Mode = read("KAIBA_T3_SESSIONS") ?? "0";
  if (!["0", "1", "auto"].includes(t3Mode)) throw new Error("KAIBA_T3_SESSIONS must be 0, 1 or auto");
  const t3Dir = resolvePath(read("T3_USERDATA_DIR"), join(homeDir, ".t3", "userdata"));
  const useT3 = t3Mode === "1" || (t3Mode === "auto" && existsSync(join(t3Dir, T3_DATABASE)));
  const xdgData = read("XDG_DATA_HOME");
  const dataBase = xdgData && isAbsolute(xdgData) ? xdgData : join(homeDir, ".local", "share");
  const sessionRoots: SessionRoots = {
    claudeAgent: resolvePath(read("CLAUDE_CONFIG_DIR"), join(homeDir, ".claude")),
    codex: resolvePath(read("CODEX_HOME"), join(homeDir, ".codex")),
    opencode: join(dataBase, "opencode"),
    antigravity: join(homeDir, ".gemini", "antigravity-cli"),
    t3code: useT3 ? t3Dir : null,
  };

  const keys: Partial<Record<AiKeyProvider, string>> = {};
  for (const [provider, name] of Object.entries(AI_KEYS) as [AiKeyProvider, string][]) {
    const key = read(name);
    if (!key) continue;
    // It becomes a header, and an error about a malformed header could show it.
    if (!/^[\x21-\x7e]+$/.test(key)) throw new Error(`${name} must be a key without spaces`);
    keys[provider] = key;
  }
  const lmstudioModel = read("KAIBA_LMSTUDIO_MODEL");
  const ai: AiConfig = {
    keys,
    ...(readSwitch("KAIBA_OPENCODE_AUTH")
      ? { openCodeAuthPath: join(sessionRoots.opencode, "auth.json") }
      : {}),
    ...(lmstudioModel ? { lmstudioModel } : {}),
  };

  return {
    operators,
    sessionRoots,
    ai,
    waits,
    github: readSwitch("KAIBA_GITHUB"),
    epicGate: findEpicGate(env, procDir, agentWorldDir === join(stateBase, "agent-world")),
    sweep,
    hostname,
    port,
    tailnetHost,
    tailnetIp,
    agentWorldDir,
    registryDir,
    leasesDir,
    gpuDir,
    waitsDir,
    cpuDir,
    dbPath,
    assetsDir,
    uploadsDir,
    emuPoolDir,
    capacities,
    pollMs,
    distDir,
    drmDir,
    procDir,
    nvidiaSmi,
    quotaLedgerPaths,
    homeDir,
    env: Object.fromEntries(Object.entries(env).filter(([name]) => !AI_KEY_NAMES.includes(name))),
  };
}

/** `epic-gate` works out its folder by itself, so it must come to the same one. */
function findEpicGate(env: Env, procDir: string, hasSameFolder: boolean): string | null {
  const path = resolve(import.meta.dirname, "../../bin/epic-gate");
  const canRun = process.platform === "linux" && Bun.which("python3", { PATH: env.PATH ?? "" }) !== null;
  return canRun && procDir === "/proc" && hasSameFolder && existsSync(path) ? path : null;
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
