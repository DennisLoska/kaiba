import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OBSERVED_CLASSES,
  probeEmulators,
  probeLmStudio,
  probeNvidiaGpu,
  readObservedUsage,
} from "../../server/observed.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-observed-test-"));
  tempDirs.push(dir);
  return dir;
}

async function addProc(
  procDir: string,
  pid: number,
  argv: string[],
  cwdTarget?: string,
): Promise<void> {
  const dir = join(procDir, String(pid));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "cmdline"), argv.join("\0") + "\0");
  if (cwdTarget !== undefined) {
    await symlink(cwdTarget, join(dir, "cwd"));
  }
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe("probeEmulators", () => {
  test("matches Android emulator qemu-system-* under /emulator/ with -avd and ignores unrelated NixOS VM", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 100, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-avd",
      "pixel_9",
      "-no-snapshot-load",
    ]);
    await addProc(procDir, 101, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-avd",
      "api_34",
    ]);
    // Duplicate avd name should be deduped.
    await addProc(procDir, 102, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-aarch64",
      "-avd",
      "pixel_9",
    ]);
    // Unrelated NixOS VM qemu must NOT count.
    await addProc(procDir, 200, [
      "/nix/store/abc-qemu/bin/qemu-system-x86_64",
      "-avd",
      "nixos-vm",
    ]);
    // Emulator without -avd flag must NOT count.
    await addProc(procDir, 201, [
      "/home/user/Android/Sdk/emulator/qemu/linux-x86_64/qemu-system-x86_64",
      "-version",
    ]);

    expect(await probeEmulators(procDir)).toEqual(["api_34", "pixel_9"]);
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

describe("probeLmStudio", () => {
  test("extracts model basename without .gguf from /.lmstudio/ llama-server and never exposes --api-key", async () => {
    const procDir = await makeTempDir();
    await addProc(procDir, 400, [
      "/home/user/.lmstudio/extensions/backends/llama.cpp/llama-server",
      "--model",
      "/home/user/.lmstudio/models/Qwen/qwen4-35b-a3b.gguf",
      "--api-key",
      "super-secret-key-999",
      "--port",
      "1234",
    ]);
    await addProc(procDir, 401, [
      "/home/user/.lmstudio/extensions/backends/llama.cpp/llama-server",
      "--model",
      "/models/gemma-3-27b",
    ]);
    // llama-server outside /.lmstudio/ must NOT count.
    await addProc(procDir, 402, [
      "/usr/local/bin/llama-server",
      "--model",
      "/tmp/other.gguf",
    ]);

    const names = await probeLmStudio(procDir);
    expect(names).toEqual(["gemma-3-27b", "qwen4-35b-a3b"]);
    expect(JSON.stringify(names)).not.toContain("super-secret-key-999");
    expect(JSON.stringify(names)).not.toContain("api-key");
  });

  test("returns [] when nothing matches and null when procDir is missing", async () => {
    const procDir = await makeTempDir();
    expect(await probeLmStudio(procDir)).toEqual([]);
    expect(await probeLmStudio(join(procDir, "missing"))).toBeNull();
  });
});

describe("probeNvidiaGpu", () => {
  test("uses cwd basename, falls back to argv[0] basename, sorts, dedupes, and omits memory numbers", async () => {
    const procDir = await makeTempDir();
    const comfyDir = join(procDir, "fake-dirs", "comfy-ui");
    const voiceboxDir = join(procDir, "fake-dirs", "voicebox");
    await mkdir(comfyDir, { recursive: true });
    await mkdir(voiceboxDir, { recursive: true });

    await addProc(procDir, 501, ["python3", "main.py"], comfyDir);
    // Duplicate cwd should dedupe.
    await addProc(procDir, 502, ["python3", "worker.py"], comfyDir);
    await addProc(procDir, 503, ["/opt/voicebox/bin/server"], voiceboxDir);
    // No cwd symlink -> fall back to argv[0] basename.
    await addProc(procDir, 504, ["/usr/local/bin/blender", "--background"]);

    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    const exec = async (cmd: string, args: readonly string[]): Promise<string> => {
      calls.push({ cmd, args });
      return "501, 18432\n502, 2048\n503, 4096\n504, 1024\n";
    };

    const names = await probeNvidiaGpu({ procDir, exec });
    expect(names).toEqual(["blender", "comfy-ui", "voicebox"]);
    expect(calls).toEqual([
      {
        cmd: "nvidia-smi",
        args: ["--query-compute-apps=pid,used_memory", "--format=csv,noheader,nounits"],
      },
    ]);
    expect(JSON.stringify(names)).not.toContain("18432");
  });

  test("returns [] when nvidia-smi reports no processes", async () => {
    const procDir = await makeTempDir();
    const names = await probeNvidiaGpu({
      procDir,
      exec: async () => "\n  \n",
    });
    expect(names).toEqual([]);
  });

  test("returns null when nvidia-smi fails, times out, or is missing", async () => {
    const procDir = await makeTempDir();
    const names = await probeNvidiaGpu({
      procDir,
      exec: async () => {
        throw new Error("ENOENT");
      },
    });
    expect(names).toBeNull();
  });

  test("under a custom procDir without exec, skips host nvidia-smi and uses optional nvidia-compute-apps.csv", async () => {
    const emptyProc = await makeTempDir();
    expect(await probeNvidiaGpu({ procDir: emptyProc })).toEqual([]);
    expect(await probeNvidiaGpu({ procDir: join(emptyProc, "missing") })).toBeNull();

    const fixtureProc = await makeTempDir();
    const appDir = join(fixtureProc, "fake-dirs", "render-worker");
    await mkdir(appDir, { recursive: true });
    await addProc(fixtureProc, 601, ["python3", "worker.py"], appDir);
    await writeFile(join(fixtureProc, "nvidia-compute-apps.csv"), "601, 4096\n");
    expect(await probeNvidiaGpu({ procDir: fixtureProc })).toEqual(["render-worker"]);
  });
});

describe("readObservedUsage", () => {
  test("returns empty arrays for all classes on an empty custom procDir without spawning nvidia-smi", async () => {
    const emptyProc = await makeTempDir();
    const observed = await readObservedUsage({ procDir: emptyProc, now: () => 2_000_000 });
    expect(observed).toEqual([
      { class: "emulators", names: [] },
      { class: "gpu-lmstudio", names: [] },
      { class: "gpu-nvidia", names: [] },
    ]);
  });

  test("returns entries in fixed order and caches for ~5s to avoid spawning nvidia-smi every second", async () => {
    const procDir = await makeTempDir();
    let execCount = 0;
    let currentTime = 1_000_000;

    const exec = async (): Promise<string> => {
      execCount += 1;
      return "";
    };
    const now = () => currentTime;

    expect(OBSERVED_CLASSES).toEqual(["emulators", "gpu-lmstudio", "gpu-nvidia"]);

    const first = await readObservedUsage({ procDir, exec, now });
    expect(first).toEqual([
      { class: "emulators", names: [] },
      { class: "gpu-lmstudio", names: [] },
      { class: "gpu-nvidia", names: [] },
    ]);
    expect(execCount).toBe(1);

    // 2s later: still cached.
    currentTime += 2_000;
    await readObservedUsage({ procDir, exec, now });
    expect(execCount).toBe(1);

    // 6s later: cache expired, re-probes.
    currentTime += 4_000;
    await readObservedUsage({ procDir, exec, now });
    expect(execCount).toBe(2);
  });
});
