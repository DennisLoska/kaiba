import { execFile } from "node:child_process";
import { access, readdir, readFile, readlink, realpath } from "node:fs/promises";
import { join } from "node:path";
import { parseBoundedInt } from "./fs-util.ts";

// Section 1 of the design: bin/epic-gate measures with the same rules, and both have to read
// contracts/epic/v1/fixtures/gpu-host/ the same way. Unavailable is null or `measured: false`, never zero.

export type GpuExec = (command: string, args: readonly string[]) => Promise<string>;

export interface GpuOptions {
  /** The claims that epic-gate writes. */
  readonly gpuDir: string;
  readonly procDir: string;
  readonly drmDir: string;
  /** The program to ask. Null never runs one, so a test cannot read this machine. */
  readonly nvidiaSmi: string | null;
  readonly homeDir?: string;
  readonly exec?: GpuExec;
  readonly now?: () => number;
}

export interface MeasuredCard {
  readonly id: string;
  readonly name: string;
  readonly total_bytes: number | null;
  readonly used_bytes: number | null;
  /** False when the memory of single programs is unknown. */
  readonly measured: boolean;
  /** True for a card that says nothing about its memory, which is only worth showing with a workload. */
  readonly optional: boolean;
  /** Memory per workload name, also of the small ones. */
  readonly workloads: ReadonlyMap<string, number>;
}

export interface GpuMeasurement {
  /** When it began. What changed after that may not be in it. */
  readonly at: number;
  /** False when neither the DRM directory nor nvidia-smi could be read. */
  readonly available: boolean;
  readonly cards: readonly MeasuredCard[];
}

type Card = Omit<MeasuredCard, "measured" | "workloads">;
interface DrmCard extends Card {
  readonly nvidia: boolean;
  readonly countsGtt: boolean;
}
interface ProcessMemory {
  readonly card: string;
  readonly pid: number;
  readonly bytes: number;
}
interface DrmClient {
  readonly card: string;
  readonly client: string;
  readonly regions: ReadonlyMap<string, number>;
}

const NVIDIA_SMI_TIMEOUT_MS = 5_000;
const NVIDIA_PCI_VENDOR = "0x10de";
const MAX_NAME_LENGTH = 100;
/** More are not faster, and their results arrive in bursts that hold up everything else. */
const PARALLEL_READS = 4;
const MIB = 1024 ** 2;
const UNITS: Readonly<Record<string, number>> = { KiB: 1024, MiB: MIB, GiB: 1024 ** 3 };

export async function measureGpus(options: GpuOptions): Promise<GpuMeasurement> {
  const at = (options.now ?? Date.now)();
  const [nvidia, drm, pids] = await Promise.all([
    readNvidia(options),
    readDrmCards(options),
    listPids(options.procDir),
  ]);

  const cards = new Map<string, Card>();
  for (const card of drm ?? []) cards.set(card.id, card);
  for (const card of nvidia?.cards ?? []) cards.set(card.id, card);

  const drmCards = new Map(
    (drm ?? []).filter((card) => !card.nvidia && !nvidia?.ids.has(card.id)).map((card) => [card.id, card]),
  );
  const processes = [
    ...(nvidia?.processes ?? []),
    ...(drmCards.size > 0 ? await readDrmMemory(options.procDir, pids ?? [], drmCards) : []),
  ];

  // A working directory is always a real path, and the home directory can be a link.
  const home = options.homeDir ?? null;
  const realHome = home && (await realpath(home).catch(() => home));
  const names = new Map<number, string>();
  await eachLimited([...new Set(processes.map(({ pid }) => pid))], async (pid) => {
    names.set(pid, await processName(join(options.procDir, String(pid)), realHome));
  });
  const workloads = new Map<string, Map<string, number>>();
  for (const { card, pid, bytes } of processes) {
    const byName = workloads.get(card) ?? new Map<string, number>();
    const name = names.get(pid) ?? "unknown";
    byName.set(name, (byName.get(name) ?? 0) + bytes);
    workloads.set(card, byName);
  }

  return {
    at,
    available: nvidia !== null || drm !== null,
    cards: [...cards.values()].map(({ id, name, total_bytes, used_bytes, optional }) => ({
      id,
      name,
      total_bytes,
      used_bytes,
      optional,
      measured: pids !== null && (drmCards.has(id) || nvidia?.measured.has(id) === true),
      workloads: workloads.get(id) ?? new Map(),
    })),
  };
}

/** The name of a process. Its arguments can hold secrets, so only the value of `--model` is ever used. */
export function workloadName(
  argv: readonly string[],
  cwd: string | null,
  homeDir: string | null,
): string {
  return (
    cleanName(modelArgument(argv)) ||
    cleanName(directoryName(cwd, homeDir)) ||
    // Some programs rewrite their command line into one string, and the rest of it must not get out.
    cleanName(lastSegment(argv[0]?.trim().split(/\s/, 1)[0] ?? "")) ||
    "unknown"
  );
}

function modelArgument(argv: readonly string[]): string {
  const index = argv.findIndex((arg) => arg === "--model" || arg.startsWith("--model="));
  const value = argv[index] === "--model" ? argv[index + 1] : argv[index]?.slice("--model=".length);
  return lastSegment(value ?? "").replace(/\.gguf$/i, "");
}

function directoryName(cwd: string | null, homeDir: string | null): string {
  const path = withoutEndSlash((cwd ?? "").replace(/ \(deleted\)$/, ""));
  // Desktop programs run in the home directory, whose name is that of the user.
  const isHome = path === withoutEndSlash(homeDir ?? "") || /^\/(?:home|Users)\/[^/]+$/.test(path);
  return isHome ? "" : lastSegment(path);
}

const withoutEndSlash = (path: string) => path.replace(/\/+$/, "");
const lastSegment = (path: string) => withoutEndSlash(path).split("/").at(-1) ?? "";

/** Without characters that cannot be printed, and with at most 100. */
function cleanName(raw: string): string {
  const printable = raw.replace(/(?! )[\p{C}\p{Z}]/gu, "").trim();
  return [...printable].slice(0, MAX_NAME_LENGTH).join("").trimEnd();
}

async function processName(dir: string, homeDir: string | null): Promise<string> {
  const [cmdline, cwd] = await Promise.all([
    readText(join(dir, "cmdline")),
    readlink(join(dir, "cwd")).catch(() => null),
  ]);
  return workloadName((cmdline ?? "").split("\0"), cwd, homeDir);
}

/** `0000:03:00.0`: lowercase, with a domain of four digits. nvidia-smi prints eight. */
function pciAddress(raw: string): string | null {
  const match = /^([0-9a-f]{4,8})(:[0-9a-f]{2}:[0-9a-f]{2}\.[0-7])$/.exec(raw.trim().toLowerCase());
  return match ? `${match[1]?.replace(/^0+(?=.{4})/, "")}${match[2]}` : null;
}

const parseCount = (raw: string) => parseBoundedInt(raw.trim(), 0, Number.MAX_SAFE_INTEGER, 16);

function parseMib(raw: string | undefined): number | null {
  const mib = parseCount(raw ?? "");
  return mib === null ? null : mib * MIB;
}

/** The cards of nvidia-smi and the memory of their processes, or null when it cannot tell. */
async function readNvidia({ nvidiaSmi, exec = runLimited }: GpuOptions) {
  if (nvidiaSmi === null) return null;
  const query = async (fields: string) => {
    try {
      const text = await exec(nvidiaSmi, [fields, "--format=csv,noheader,nounits"]);
      return text.split(/\r?\n/).filter((line) => line.trim().length > 0);
    } catch {
      return null;
    }
  };

  const gpuLines = await query("--query-gpu=pci.bus_id,name,memory.total,memory.used");
  if (gpuLines === null) return null;
  const cards: Card[] = [];
  for (const line of gpuLines) {
    const cells = line.split(",");
    const id = pciAddress(cells[0] ?? "");
    if (id === null || cells.length < 4) continue;
    cards.push({
      id,
      name: cleanName(cells.slice(1, -2).join(",")) || `GPU ${id}`,
      total_bytes: parseMib(cells.at(-2)),
      used_bytes: parseMib(cells.at(-1)),
      optional: false,
    });
  }

  const ids: ReadonlySet<string> = new Set(cards.map(({ id }) => id));
  const appLines = await query("--query-compute-apps=gpu_bus_id,pid,used_memory");
  const measured = new Set(appLines === null ? [] : ids);
  const processes: ProcessMemory[] = [];
  for (const line of appLines ?? []) {
    const [bus = "", pidText = "", memory] = line.split(",");
    const card = pciAddress(bus);
    if (card === null) continue;
    const pid = parseCount(pidText);
    const bytes = parseMib(memory);
    if (pid === null || bytes === null) measured.delete(card);
    else processes.push({ card, pid, bytes });
  }
  return { cards, ids, measured, processes };
}

/** A program that waits for a broken driver does not even die from SIGKILL. Never start a second one. */
let unkillable = false;

function runLimited(command: string, args: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    if (unkillable) {
      reject(new Error(`${command} still hangs`));
      return;
    }
    const child = execFile(command, [...args], { shell: false, maxBuffer: MIB }, (error, stdout) => {
      clearTimeout(timer);
      unkillable = false;
      if (error) reject(error);
      else resolve(stdout);
    });
    // The option `timeout` of execFile would wait for the program to end.
    const timer = setTimeout(() => {
      unkillable = true;
      child.kill("SIGKILL");
      reject(new Error(`${command} took longer than ${NVIDIA_SMI_TIMEOUT_MS} ms`));
    }, NVIDIA_SMI_TIMEOUT_MS);
  });
}

async function readDrmCards({ drmDir, procDir }: GpuOptions): Promise<DrmCard[] | null> {
  const entries = await readdir(drmDir).catch(() => null);
  if (entries === null) return null;
  const cards = entries
    .filter((entry) => /^card\d+$/.test(entry))
    .map((entry) => readDrmCard(join(drmDir, entry, "device"), procDir));
  return (await Promise.all(cards)).filter((card) => card !== null);
}

async function readDrmCard(deviceDir: string, procDir: string): Promise<DrmCard | null> {
  const uevent = await readText(join(deviceDir, "uevent"));
  const id = pciAddress(/^PCI_SLOT_NAME=(.*)$/m.exec(uevent ?? "")?.[1] ?? "");
  if (id === null) return null;

  const vendor = (await readText(join(deviceDir, "vendor")))?.trim().toLowerCase();
  if (vendor === NVIDIA_PCI_VENDOR) {
    const unknown = { total_bytes: null, used_bytes: null };
    return { id, name: `GPU ${id}`, ...unknown, optional: false, nvidia: true, countsGtt: false };
  }

  const bytes = async (file: string) => parseCount((await readText(join(deviceDir, file))) ?? "");
  const [vramTotal, vramUsed, gttTotal, gttUsed, isDiscrete, product] = await Promise.all([
    bytes("mem_info_vram_total"),
    bytes("mem_info_vram_used"),
    bytes("mem_info_gtt_total"),
    bytes("mem_info_gtt_used"),
    // Only look whether they exist: reading `pcie_bw` takes a second.
    Promise.all(["mem_busy_percent", "pcie_bw"].map((file) => exists(join(deviceDir, file)))),
    readText(join(deviceDir, "product_name")),
  ]);
  const unified =
    vramTotal !== null && gttTotal !== null && gttTotal > vramTotal && !isDiscrete.includes(true);
  const sum = (a: number | null, b: number | null) => (a === null || b === null ? null : a + b);
  const total = unified ? sum(vramTotal, gttTotal) : vramTotal;

  return {
    id,
    name: cleanName(product ?? "") || (unified && (await processorGpuName(procDir))) || `GPU ${id}`,
    total_bytes: total,
    used_bytes: unified ? sum(vramUsed, gttUsed) : vramUsed,
    optional: total === null,
    nvidia: false,
    countsGtt: unified || total === null,
  };
}

/** The graphics part in the name of a processor. */
async function processorGpuName(procDir: string): Promise<string> {
  const model = /^model name\s*:(.*)$/m.exec((await readText(join(procDir, "cpuinfo"))) ?? "")?.[1];
  const name = /Radeon.*/.exec(model ?? "")?.[0];
  return name ? cleanName(`AMD ${name}`) : "";
}

/** The process IDs in ascending order, or null when the directory cannot be read. */
async function listPids(procDir: string): Promise<number[] | null> {
  const entries = await readdir(procDir).catch(() => null);
  if (entries === null) return null;
  return entries.filter((entry) => /^\d+$/.test(entry)).map(Number).sort((a, b) => a - b);
}

async function readDrmMemory(
  procDir: string,
  pids: readonly number[],
  cards: ReadonlyMap<string, DrmCard>,
): Promise<ProcessMemory[]> {
  const clients = new Map<number, DrmClient[]>();
  await eachLimited(pids, async (pid) => {
    const found = await readDrmClients(join(procDir, String(pid)));
    if (found.length > 0) clients.set(pid, found);
  });

  // Descriptors can be shared and inherited, so a client counts once, for the lowest PID.
  const seen = new Set<string>();
  const processes: ProcessMemory[] = [];
  for (const pid of pids) {
    for (const { card: id, client, regions } of clients.get(pid) ?? []) {
      const card = cards.get(id);
      const key = `${id} ${client}`;
      if (!card || seen.has(key)) continue;
      seen.add(key);
      let bytes = 0;
      for (const [region, size] of regions) {
        if (/^(?:vram|local)\d*$/.test(region) || (card.countsGtt && region === "gtt")) bytes += size;
      }
      processes.push({ card: id, pid, bytes });
    }
  }
  return processes;
}

/** Skips what cannot be read, such as the processes of other users. */
async function readDrmClients(processDir: string): Promise<DrmClient[]> {
  const descriptors = await readdir(join(processDir, "fd")).catch(() => []);
  const clients: DrmClient[] = [];
  for (const fd of descriptors) {
    const target = await readlink(join(processDir, "fd", fd)).catch(() => "");
    if (!target.startsWith("/dev/dri/")) continue;
    const client = parseDrmClient((await readText(join(processDir, "fdinfo", fd))) ?? "");
    if (client) clients.push(client);
  }
  return clients;
}

function parseDrmClient(fdinfo: string): DrmClient | null {
  const fields = new Map<string, string>();
  for (const line of fdinfo.split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) fields.set(line.slice(0, colon), line.slice(colon + 1).trim());
  }
  const card = pciAddress(fields.get("drm-pdev") ?? "");
  const client = fields.get("drm-client-id");
  if (card === null || !client) return null;

  const regions = new Map<string, number>();
  // `drm-memory` is the older key for the same value.
  for (const prefix of ["drm-memory-", "drm-resident-"]) {
    for (const [key, value] of fields) {
      const bytes = key.startsWith(prefix) ? parseSize(value) : null;
      if (bytes !== null) regions.set(key.slice(prefix.length), bytes);
    }
  }
  return { card, client, regions };
}

function parseSize(text: string): number | null {
  const [, digits = "", unit] = /^(\d+)(?:\s*(KiB|MiB|GiB))?$/.exec(text) ?? [];
  const value = parseCount(digits);
  return value === null ? null : value * (unit ? (UNITS[unit] ?? 1) : 1);
}

const readText = (path: string) => readFile(path, "utf8").catch(() => null);

const exists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

async function eachLimited<T>(
  items: readonly T[],
  run: (item: T) => Promise<void>,
): Promise<void> {
  const queue = items.values();
  await Promise.all(
    Array.from({ length: PARALLEL_READS }, async () => {
      for (const item of queue) await run(item);
    }),
  );
}
