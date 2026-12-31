import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OBSERVED_CLASSES,
  probeEmulators,
  readObservedUsage,
} from "../../server/observed.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-observed-test-"));
  tempDirs.push(dir);
  return dir;
}

async function addProc(procDir: string, pid: number, argv: string[]): Promise<void> {
  const dir = join(procDir, String(pid));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "cmdline"), `${argv.join("\0")}\0`);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("probeEmulators", () => {
  test("matches Android emulator qemu-system-* under /emulator/ with -avd and ignores unrelated VM", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-avd",
      "example_avd_1",
      "-no-snapshot-load",
    ]);
    await addProc(procDir, 101, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-avd",
      "example_avd_2",
    ]);
    // Duplicate avd name should be deduped.
    await addProc(procDir, 102, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-aarch64",
      "-avd",
      "example_avd_1",
    ]);
    // Unrelated VM qemu must NOT count.
    await addProc(procDir, 200, [
      "/nix/store/abc-qemu/bin/qemu-system-x86_64",
      "-avd",
      "other-vm",
    ]);
    // Emulator without -avd flag must NOT count.
    await addProc(procDir, 201, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-version",
    ]);

    expect(await probeEmulators(procDir)).toEqual(["example_avd_1", "example_avd_2"]);
  });

  test("returns [] when procDir has no emulators and null when procDir is missing", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 1, ["/sbin/init"]);
    expect(await probeEmulators(procDir)).toEqual([]);
    expect(await probeEmulators(join(procDir, "does-not-exist"))).toBeNull();
  });

  test("truncates names to 100 chars and caps at 20 entries", async () => {
    const procDir = await makeTempDir();
    for (let i = 0; i < 25; i += 1) {
      const name = `avd-${String(i).padStart(2, "0")}-${"x".repeat(120)}`;
      await addProc(procDir, 300 + i, [
        "/opt/emulator/qemu-system-x86_64",
        "-avd",
        name,
      ]);
    }
    const names = await probeEmulators(procDir);
    expect(names).not.toBeNull();
    expect(names!.length).toBe(20);
    expect(names!.every((n) => n.length <= 100)).toBe(true);
  });
});

describe("readObservedUsage", () => {
  test("reports only emulators without a device field", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [
      "/opt/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-avd",
      "example-avd",
    ]);

    expect(OBSERVED_CLASSES).toEqual(["emulators"]);
    const observed = await readObservedUsage({ procDir });
    expect(observed).toEqual([{ class: "emulators", names: ["example-avd"] }]);
  });

  test("returns null names when procDir is missing and [] when empty", async () => {
    const procDir = await makeTempDir();
    expect(await readObservedUsage({ procDir })).toEqual([{ class: "emulators", names: [] }]);
    expect(await readObservedUsage({ procDir: join(procDir, "missing") })).toEqual([
      { class: "emulators", names: null },
    ]);
  });
});
