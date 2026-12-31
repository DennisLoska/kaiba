import { execFile } from "node:child_process";
import { readdir, readFile, readlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { OBSERVED_CLASSES, type WorldObserved } from "../src/shared/contracts.ts";

export { OBSERVED_CLASSES };

const NVIDIA_SMI_TIMEOUT_MS = 1_500;
const MAX_OBSERVED_NAME_LENGTH = 100;
const MAX_OBSERVED_NAMES = 20;
const OBSERVED_CACHE_TTL_MS = 5_000;
const AMD_PCI_VENDOR = "0x1002";

export type ObservedExec = (cmd: string, args: readonly string[]) => Promise<string>;

export interface ProbeNvidiaGpuOptions {
  readonly procDir?: string;
  readonly exec?: ObservedExec;
}

export interface ProbeAmdDeviceOptions {
  readonly drmDir?: string;
  readonly procDir?: string;
}

export interface ReadObservedOptions {
  readonly procDir?: string;
  readonly drmDir?: string;
  readonly exec?: ObservedExec;
  readonly now?: () => number;
}

interface ObservedCache {
  readonly procDir: string;
  readonly drmDir: string;
  readonly exec: ObservedExec | undefined;
  readonly at: number;
  readonly entries: readonly WorldObserved[];
}

interface InFlightObserved {
  readonly procDir: string;
  readonly drmDir: string;
  readonly exec: ObservedExec | undefined;
  readonly promise: Promise<readonly WorldObserved[]>;
}

let observedCache: ObservedCache | null = null;
let inFlightObserved: InFlightObserved | null = null;

function defaultExec(cmd: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      [...args],
      { shell: false, timeout: NVIDIA_SMI_TIMEOUT_MS, maxBuffer: 64 * 1024 },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      },
    );
  });
}

function normalizeObservedNames(rawNames: Iterable<string>): string[] {
  const unique = new Set<string>();
  for (const raw of rawNames) {
    const name = raw.trim().slice(0, MAX_OBSERVED_NAME_LENGTH);
    if (name.length > 0) unique.add(name);
  }
  return [...unique].sort().slice(0, MAX_OBSERVED_NAMES);
}

export async function listProcPids(procDir: string): Promise<string[] | null> {
  try {
    const entries = await readdir(procDir);
    return entries.filter((entry) => /^\d+$/.test(entry));
  } catch {
    return null;
  }
}

async function readProcArgv(procDir: string, pid: string): Promise<string[] | null> {
  try {
    const raw = await readFile(join(procDir, pid, "cmdline"), "utf8");
    if (raw.length === 0) return [];
    const trimmed = raw.endsWith("\0") ? raw.slice(0, -1) : raw;
    return trimmed.length === 0 ? [] : trimmed.split("\0");
  } catch {
    return null;
  }
}

export async function probeEmulators(procDir = "/proc"): Promise<string[] | null> {
  const pids = await listProcPids(procDir);
  if (pids === null) return null;

  const names: string[] = [];
  for (const pid of pids) {
    const argv = await readProcArgv(procDir, pid);
    const exe = argv?.[0];
    if (!exe) continue;
    if (!basename(exe).startsWith("qemu-system-") || !exe.includes("/emulator/")) continue;

    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      if (arg === "-avd" && i + 1 < argv.length) {
        const avd = argv[i + 1];
        if (avd) names.push(avd);
        break;
      }
      if (arg?.startsWith("-avd=")) {
        const avd = arg.slice("-avd=".length);
        if (avd) names.push(avd);
        break;
      }
    }
  }

  return normalizeObservedNames(names);
}

export async function probeLmStudio(procDir = "/proc"): Promise<string[] | null> {
  const pids = await listProcPids(procDir);
  if (pids === null) return null;

  const names: string[] = [];
  for (const pid of pids) {
    const argv = await readProcArgv(procDir, pid);
    const exe = argv?.[0];
    if (!exe) continue;
    if (basename(exe) !== "llama-server" || !exe.includes("/.lmstudio/")) continue;

    // Read only --model; never read or expose other args (such as --api-key).
    for (let i = 1; i < argv.length; i += 1) {
      const arg = argv[i];
      let modelPath: string | undefined;
      if (arg === "--model" && i + 1 < argv.length) {
        modelPath = argv[i + 1];
      } else if (arg?.startsWith("--model=")) {
        modelPath = arg.slice("--model=".length);
      }
      if (modelPath) {
        const base = basename(modelPath.replace(/[\\/]+$/, ""));
        const modelName = base.replace(/\.gguf$/i, "");
        if (modelName) names.push(modelName);
        break;
      }
    }
  }

  return normalizeObservedNames(names);
}

async function resolveNvidiaProcessName(procDir: string, pid: string): Promise<string | null> {
  try {
    const cwd = await readlink(join(procDir, pid, "cwd"));
    const cwdName = basename(cwd.replace(/[\\/]+$/, "")).trim();
    if (cwdName) return cwdName;
  } catch {
    // Fall back to argv[0] basename when cwd symlink is unreadable or absent.
  }

  const argv = await readProcArgv(procDir, pid);
  const exe = argv?.[0];
  if (!exe) return null;
  const exeName = basename(exe.replace(/[\\/]+$/, "")).trim();
  return exeName || null;
}

const NVIDIA_SMI_ARGS = [
  "--query-compute-apps=pid,used_memory",
  "--format=csv,noheader,nounits",
] as const;

const NVIDIA_GPU_NAME_ARGS = ["--query-gpu=name", "--format=csv,noheader"] as const;

function normalizeDeviceName(raw: string): string | null {
  const name = raw.trim().slice(0, MAX_OBSERVED_NAME_LENGTH);
  return name.length > 0 ? name : null;
}

async function readNvidiaComputeApps(
  procDir: string,
  exec: ObservedExec | undefined,
): Promise<string | null> {
  if (exec) {
    try {
      return await exec("nvidia-smi", NVIDIA_SMI_ARGS);
    } catch {
      return null;
    }
  }

  // Under a custom procDir (e.g. KAIBA_PROC_DIR in tests), never invoke host nvidia-smi.
  // Read an optional `<procDir>/nvidia-compute-apps.csv` fixture, treat an existing directory
  // without it as having no NVIDIA processes, and return null when procDir itself is missing.
  if (procDir !== "/proc") {
    const pids = await listProcPids(procDir);
    if (pids === null) return null;
    try {
      return await readFile(join(procDir, "nvidia-compute-apps.csv"), "utf8");
    } catch (error) {
      return (error as NodeJS.ErrnoException)?.code === "ENOENT" ? "" : null;
    }
  }

  try {
    return await defaultExec("nvidia-smi", NVIDIA_SMI_ARGS);
  } catch {
    return null;
  }
}

export async function probeNvidiaDevice(
  options: ProbeNvidiaGpuOptions = {},
): Promise<string | null> {
  const procDir = options.procDir ?? "/proc";
  let stdout: string | null = null;

  if (options.exec) {
    try {
      stdout = await options.exec("nvidia-smi", NVIDIA_GPU_NAME_ARGS);
    } catch {
      return null;
    }
  } else if (procDir !== "/proc") {
    // Under a custom procDir, never spawn host nvidia-smi; read optional fixture file instead.
    try {
      stdout = await readFile(join(procDir, "nvidia-gpu-name.txt"), "utf8");
    } catch {
      return null;
    }
  } else {
    try {
      stdout = await defaultExec("nvidia-smi", NVIDIA_GPU_NAME_ARGS);
    } catch {
      return null;
    }
  }

  for (const rawLine of stdout.split(/\r?\n/)) {
    const name = normalizeDeviceName(rawLine);
    if (name !== null) return name;
  }
  return null;
}

export async function probeAmdDevice(
  options: ProbeAmdDeviceOptions = {},
): Promise<string | null> {
  const drmDir = options.drmDir ?? "/sys/class/drm";
  const procDir = options.procDir ?? "/proc";

  try {
    const cards = (await readdir(drmDir))
      .filter((entry) => /^card\d+$/.test(entry))
      .map((entry) => ({ name: entry, index: Number(entry.slice("card".length)) }))
      .sort((a, b) => a.index - b.index);

    for (const card of cards) {
      const deviceDir = join(drmDir, card.name, "device");
      const vendor = await readFile(join(deviceDir, "vendor"), "utf8")
        .then((text) => text.trim().toLowerCase())
        .catch(() => null);
      if (vendor !== AMD_PCI_VENDOR) continue;

      const productName = await readFile(join(deviceDir, "product_name"), "utf8")
        .then((text) => normalizeDeviceName(text))
        .catch(() => null);
      if (productName !== null) return productName;
    }
  } catch {
    // Fall through to /proc/cpuinfo when drmDir is unreadable or absent.
  }

  try {
    const cpuinfo = await readFile(join(procDir, "cpuinfo"), "utf8");
    const modelMatch = /^model name\s*:\s*(.+)$/im.exec(cpuinfo);
    const radeonMatch = modelMatch?.[1]?.match(/\bRadeon\b.*$/i);
    if (radeonMatch) {
      const raw = radeonMatch[0].trim();
      const label = /^AMD\b/i.test(raw) ? raw : `AMD ${raw}`;
      return normalizeDeviceName(label);
    }
  } catch {
    // cpuinfo unreadable or absent.
  }

  return null;
}

export async function probeNvidiaGpu(
  options: ProbeNvidiaGpuOptions = {},
): Promise<string[] | null> {
  const procDir = options.procDir ?? "/proc";
  const stdout = await readNvidiaComputeApps(procDir, options.exec);
  if (stdout === null) return null;

  const pids = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const pid = rawLine.split(",", 1)[0]?.trim() ?? "";
    if (/^\d+$/.test(pid)) pids.add(pid);
  }

  const names: string[] = [];
  for (const pid of pids) {
    const name = await resolveNvidiaProcessName(procDir, pid);
    if (name) names.push(name);
  }

  return normalizeObservedNames(names);
}

function cloneObserved(entries: readonly WorldObserved[]): WorldObserved[] {
  return entries.map((entry) => ({
    class: entry.class,
    device: entry.device,
    names: entry.names === null ? null : [...entry.names],
  }));
}

export async function readObservedUsage(
  options: ReadObservedOptions = {},
): Promise<WorldObserved[]> {
  const procDir = options.procDir ?? "/proc";
  const drmDir = options.drmDir ?? "/sys/class/drm";
  const exec = options.exec;
  const nowMs = (options.now ?? Date.now)();

  if (
    observedCache !== null &&
    observedCache.procDir === procDir &&
    observedCache.drmDir === drmDir &&
    observedCache.exec === exec &&
    nowMs >= observedCache.at &&
    nowMs - observedCache.at < OBSERVED_CACHE_TTL_MS
  ) {
    return cloneObserved(observedCache.entries);
  }

  if (
    inFlightObserved !== null &&
    inFlightObserved.procDir === procDir &&
    inFlightObserved.drmDir === drmDir &&
    inFlightObserved.exec === exec
  ) {
    return cloneObserved(await inFlightObserved.promise);
  }

  const probePromise = (async (): Promise<readonly WorldObserved[]> => {
    const [emulators, lmStudio, nvidia, amdDevice, nvidiaDevice] = await Promise.all([
      probeEmulators(procDir),
      probeLmStudio(procDir),
      probeNvidiaGpu({ procDir, exec }),
      probeAmdDevice({ drmDir, procDir }),
      probeNvidiaDevice({ procDir, exec }),
    ]);

    const entries: WorldObserved[] = [
      { class: "emulators", device: null, names: emulators },
      { class: "gpu-lmstudio", device: amdDevice, names: lmStudio },
      { class: "gpu-nvidia", device: nvidiaDevice, names: nvidia },
    ];
    observedCache = { procDir, drmDir, exec, at: nowMs, entries };
    return entries;
  })();

  const flight: InFlightObserved = { procDir, drmDir, exec, promise: probePromise };
  inFlightObserved = flight;
  try {
    return cloneObserved(await probePromise);
  } finally {
    if (inFlightObserved === flight) inFlightObserved = null;
  }
}
