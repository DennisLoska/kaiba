import { readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { EMULATOR_SERIAL_PATTERN, type WorldObservedDevice } from "../src/shared/contracts.ts";
import { cachedFor, parseBoundedInt } from "./fs-util.ts";

const MAX_NAME_LENGTH = 100;
const MAX_EMULATORS = 20;
const EMULATORS_CACHE_TTL_MS = 5_000;
/** `/proc` counts in USER_HZ, which is 100 on every architecture that has an emulator. */
const MS_PER_TICK = 10;
const BOOT_JITTER_MS = 5_000;
// Larger values are no times, and the last date that the contract can hold is in the year 9999.
const MAX_BOOT_SECONDS = 100_000_000_000;
const MAX_TICKS = 1_000_000_000_000;

/** A running emulator, before anybody asks who holds it. */
export type RunningEmulator = Pick<WorldObservedDevice, "name" | "serial" | "started_at">;

export interface ReadEmulatorsOptions {
  readonly procDir?: string;
  /** `XDG_RUNTIME_DIR` of the user whose emulators run here. */
  readonly runtimeDir?: string | null;
  readonly now?: () => number;
}

export async function listProcPids(procDir: string): Promise<string[] | null> {
  try {
    const entries = await readdir(procDir);
    return entries.filter((entry) => /^\d+$/.test(entry));
  } catch {
    return null;
  }
}

const readText = (path: string) => readFile(path, "utf8").catch(() => "");

/** Every emulator that runs, or null when the processes cannot be read. */
export async function probeEmulators(
  procDir = "/proc",
  runtimeDir: string | null = null,
): Promise<RunningEmulator[] | null> {
  const pids = await listProcPids(procDir);
  if (pids === null) return null;

  const emulators: RunningEmulator[] = [];
  let bootMs: number | null | undefined;
  for (const pid of pids) {
    const argv = (await readText(join(procDir, pid, "cmdline"))).split("\0");
    const name = isEmulator(argv[0] ?? "") ? avdName(argv) : "";
    if (!name) continue;
    bootMs ??= await readBootTime(procDir);
    emulators.push({
      name,
      serial: portSerial(argv) ?? (runtimeDir ? await writtenSerial(runtimeDir, pid) : null),
      started_at: startTime(await readText(join(procDir, pid, "stat")), bootMs),
    });
  }
  // The same order on every probe, also for two that have no serial.
  const sortKey = ({ name, serial, started_at }: RunningEmulator) =>
    [name, serial ?? "", started_at ?? ""].join("\0");
  return emulators
    .sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : 1))
    .slice(0, MAX_EMULATORS);
}

const isEmulator = (exe: string) =>
  basename(exe).startsWith("qemu-system-") && exe.includes("/emulator/");

/** The value of `-flag value` or `-flag=value`. */
function argument(argv: readonly string[], flag: string): string | undefined {
  const index = argv.findIndex((arg) => arg === flag || arg.startsWith(`${flag}=`));
  return argv[index] === flag ? argv[index + 1] : argv[index]?.slice(flag.length + 1);
}

function avdName(argv: readonly string[]): string {
  const raw = argument(argv, "-avd") ?? argv.find((arg) => /^@./.test(arg))?.slice(1) ?? "";
  return [...raw.trim()].slice(0, MAX_NAME_LENGTH).join("");
}

function toSerial(port: string | undefined): string | null {
  const serial = `emulator-${port}`;
  return EMULATOR_SERIAL_PATTERN.test(serial) ? serial : null;
}

const portSerial = (argv: readonly string[]) =>
  toSerial(argument(argv, "-port")) ?? toSerial(argument(argv, "-ports")?.split(",")[0]);

/** Without a port in its arguments, an emulator takes a free one and writes it down. */
async function writtenSerial(runtimeDir: string, pid: string): Promise<string | null> {
  // The file holds a token as well, so only this one line is ever used.
  const text = await readText(join(runtimeDir, "avd", "running", `pid_${pid}.ini`));
  return toSerial(/^port\.serial\s*=\s*(\d+)\s*$/m.exec(text)?.[1]);
}

/** Field 22 of `stat`. The name in field 2 can itself contain spaces and brackets. */
function startTime(stat: string, bootMs: number | null): string | null {
  const afterName = stat.slice(stat.lastIndexOf(")") + 1).trim().split(" ");
  const ticks = parseBoundedInt(afterName[22 - 3] ?? "", 0, MAX_TICKS);
  if (ticks === null || bootMs === null) return null;
  return new Date(bootMs + ticks * MS_PER_TICK).toISOString();
}

let knownBoot: { readonly procDir: string; readonly ms: number } | null = null;

/** `btime` moves by a second when the clock is adjusted, and no start time may move with it. */
async function readBootTime(procDir: string): Promise<number | null> {
  const btime = /^btime (\d+)$/m.exec(await readText(join(procDir, "stat")))?.[1];
  const seconds = parseBoundedInt(btime ?? "", 0, MAX_BOOT_SECONDS);
  if (seconds === null) return null;
  const ms = seconds * 1_000;
  if (knownBoot?.procDir !== procDir || Math.abs(ms - knownBoot.ms) >= BOOT_JITTER_MS) {
    knownBoot = { procDir, ms };
  }
  return knownBoot.ms;
}

const cachedEmulators = cachedFor(EMULATORS_CACHE_TTL_MS, (key) => {
  const [procDir, runtimeDir] = JSON.parse(key) as [string, string | null];
  return probeEmulators(procDir, runtimeDir);
});

/** What `probeEmulators` found in the last 5 seconds. */
export function readEmulators({
  procDir = "/proc",
  runtimeDir = null,
  now = Date.now,
}: ReadEmulatorsOptions = {}): Promise<readonly RunningEmulator[] | null> {
  // The process IDs of another directory are not those of this host.
  const ownRuntimeDir = procDir === "/proc" ? runtimeDir : null;
  return cachedEmulators(JSON.stringify([procDir, ownRuntimeDir]), now());
}
