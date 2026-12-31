import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeEmulators, readEmulators } from "../../server/observed.ts";

const tempDirs: string[] = [];
const QEMU = "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64";
/** 2026-01-05T00:00:00.000Z */
const BOOT = 1_767_571_200;

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-observed-test-"));
  tempDirs.push(dir);
  return dir;
}

async function addProc(procDir: string, pid: number, argv: string[], stat?: string): Promise<void> {
  const dir = join(procDir, String(pid));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "cmdline"), `${argv.join("\0")}\0`);
  if (stat !== undefined) await writeFile(join(dir, "stat"), stat);
}

/** A process that started `ticks` after the boot. Fields 3 to 21 are counted up, so a wrong one shows. */
const statLine = (pid: number, name: string, ticks: number | string) =>
  `${pid} (${name}) S ${Array.from({ length: 18 }, (_, i) => i + 4).join(" ")} ${ticks} 6971994112 535032\n`;
const setBoot = (procDir: string, seconds: number) =>
  writeFile(join(procDir, "stat"), `cpu  1 2 3\nintr 5\nbtime ${seconds}\nprocesses 9\n`);

const serials = async (procDir: string, runtimeDir: string | null = null) =>
  (await probeEmulators(procDir, runtimeDir))?.map(({ serial }) => serial);

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("probeEmulators", () => {
  test("finds the emulators of Android and no other machine, by -avd X, -avd=X and @X", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [QEMU, "-avd", "example_avd_2", "-no-snapshot-load"]);
    await addProc(procDir, 101, [QEMU, "-avd=example_avd_3"]);
    await addProc(procDir, 102, [QEMU.replace("x86_64", "aarch64"), "-no-window", "@example_avd_1"]);
    await addProc(procDir, 200, ["/nix/store/abc-qemu/bin/qemu-system-x86_64", "-avd", "other-vm"]);
    await addProc(procDir, 201, [QEMU, "-version"]);
    await addProc(procDir, 202, ["/opt/emulator/emulator", "-avd", "launcher"]);

    expect((await probeEmulators(procDir))?.map(({ name }) => name)).toEqual([
      "example_avd_1",
      "example_avd_2",
      "example_avd_3",
    ]);
  });

  test("two processes with one name are two devices, in the order of their serials", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [QEMU, "-avd", "example_avd", "-port", "5556", "-read-only"]);
    await addProc(procDir, 101, [QEMU, "-avd", "example_avd", "-port", "5554", "-read-only"]);
    expect(await probeEmulators(procDir)).toEqual([
      { name: "example_avd", serial: "emulator-5554", started_at: null },
      { name: "example_avd", serial: "emulator-5556", started_at: null },
    ]);
  });

  test("returns [] when procDir has no emulators and null when procDir is missing", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 1, ["/sbin/init"]);
    expect(await probeEmulators(procDir)).toEqual([]);
    expect(await probeEmulators(join(procDir, "does-not-exist"))).toBeNull();
  });

  test("truncates names to 100 characters and caps at 20 entries", async () => {
    const procDir = await makeTempDir();
    for (let i = 0; i < 25; i += 1) {
      const name = `avd-${String(i).padStart(2, "0")}-${"x".repeat(120)}`;
      await addProc(procDir, 300 + i, [QEMU, "-avd", name]);
    }
    const names = (await probeEmulators(procDir))?.map(({ name }) => name) ?? [];
    expect(names).toHaveLength(20);
    expect(names.every((name) => name.length === 100)).toBe(true);
    expect(names.at(-1)).toStartWith("avd-19-");
  });
});

describe("the serial of an emulator", () => {
  test("comes from -port, or from the first number of -ports", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [QEMU, "-avd", "a", "-port", "5558"]);
    await addProc(procDir, 101, [QEMU, "-avd", "b", "-ports", "5560,5561"]);
    await addProc(procDir, 102, [QEMU, "-avd", "c"]);
    await addProc(procDir, 103, [QEMU, "-avd", "d", "-port", "none"]);
    await addProc(procDir, 104, [QEMU, "-avd", "e", "-port"]);
    expect(await serials(procDir)).toEqual(["emulator-5558", "emulator-5560", null, null, null]);
  });

  test("else comes from the file that the emulator writes", async () => {
    const [procDir, runtimeDir] = [await makeTempDir(), await makeTempDir()];
    const running = join(runtimeDir, "avd", "running");
    await mkdir(running, { recursive: true });
    await addProc(procDir, 100, [QEMU, "-avd", "a"]);
    await addProc(procDir, 101, [QEMU, "-avd", "b"]);
    await addProc(procDir, 102, [QEMU, "-avd", "c", "-port", "5558"]);
    await writeFile(join(running, "pid_100.ini"), "avd.name=a\nport.serial=5554\nport.adb=5555\n");
    await writeFile(join(running, "pid_101.ini"), "avd.name=b\nport.serial=oops\n");
    await writeFile(join(running, "pid_102.ini"), "port.serial=5570\n");
    expect(await serials(procDir, runtimeDir)).toEqual(["emulator-5554", null, "emulator-5558"]);
    expect(await serials(procDir)).toEqual([null, null, "emulator-5558"]);
    // The runtime directory of this host says nothing about the processes of another one.
    expect(
      (await readEmulators({ procDir, runtimeDir }))?.map(({ serial }) => serial),
    ).toEqual([null, null, "emulator-5558"]);
  });
});

describe("the start of an emulator", () => {
  const starts = async (procDir: string) =>
    (await probeEmulators(procDir))?.map(({ started_at }) => started_at);

  test("is counted in ticks after the boot, whatever the process is called", async () => {
    const procDir = await makeTempDir();
    await setBoot(procDir, BOOT);
    await addProc(procDir, 100, [QEMU, "-avd", "a"], statLine(100, "qemu-system-x86", 360_050));
    await addProc(procDir, 101, [QEMU, "-avd", "b"], statLine(101, "a (b) c) S 1", 100));
    await addProc(procDir, 102, [QEMU, "-avd", "c"], statLine(102, "x", "-1"));
    await addProc(procDir, 103, [QEMU, "-avd", "d"], "103 (short) S 1 2\n");
    await addProc(procDir, 104, [QEMU, "-avd", "e"], statLine(104, "x", "999999999999999"));
    await addProc(procDir, 105, [QEMU, "-avd", "f"]);
    expect(await starts(procDir)).toEqual([
      "2026-01-05T01:00:00.500Z",
      "2026-01-05T00:00:01.000Z",
      null,
      null,
      null,
      null,
    ]);
  });

  test("is unknown without the time of the boot", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [QEMU, "-avd", "a"], statLine(100, "x", 100));
    expect(await starts(procDir)).toEqual([null]);
    await writeFile(join(procDir, "stat"), "cpu 1 2 3\n");
    expect(await starts(procDir)).toEqual([null]);
  });

  test("stays the same while the time of the boot moves by less than 5 seconds", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [QEMU, "-avd", "a"], statLine(100, "x", 0));
    const startsWithBoot = async (seconds: number) => {
      await setBoot(procDir, seconds);
      return (await starts(procDir))?.[0];
    };
    expect(await startsWithBoot(BOOT)).toBe("2026-01-05T00:00:00.000Z");
    for (const jitter of [1, -1, 4, -4]) {
      expect(await startsWithBoot(BOOT + jitter)).toBe("2026-01-05T00:00:00.000Z");
    }
    expect(await startsWithBoot(BOOT + 5)).toBe("2026-01-05T00:00:05.000Z");
    expect(await startsWithBoot(BOOT + 1)).toBe("2026-01-05T00:00:05.000Z");
  });
});

describe("readEmulators", () => {
  test("probes at most every 5 seconds, and again when the clock was set back", async () => {
    const procDir = await makeTempDir();
    let time = 1_000_000;
    const count = async () => (await readEmulators({ procDir, now: () => time }))?.length;
    expect(await count()).toBe(0);
    await addProc(procDir, 100, [QEMU, "-avd", "a"]);
    time += 4_999;
    expect(await count()).toBe(0);
    time += 1;
    expect(await count()).toBe(1);
    await addProc(procDir, 101, [QEMU, "-avd", "b"]);
    time -= 1;
    expect(await count()).toBe(2);
  });

  test("is null when the processes cannot be read, never empty", async () => {
    const procDir = await makeTempDir();
    expect(await readEmulators({ procDir: join(procDir, "missing") })).toBeNull();
  });
});
