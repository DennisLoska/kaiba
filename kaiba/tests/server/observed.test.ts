import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OBSERVED_CLASSES,
  probeAmdDevice,
  probeEmulators,
  probeLmStudio,
  probeNvidiaDevice,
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

describe("probeNvidiaDevice", () => {
  test("queries nvidia-smi for GPU name and trims output", async () => {
    const procDir = await makeTempDir();
    const calls: Array<{ cmd: string; args: readonly string[] }> = [];
    const exec = async (cmd: string, args: readonly string[]): Promise<string> => {
      calls.push({ cmd, args });
      return "NVIDIA GeForce RTX 5090\n";
    };

    expect(await probeNvidiaDevice({ procDir, exec })).toBe("NVIDIA GeForce RTX 5090");
    expect(calls).toEqual([
      { cmd: "nvidia-smi", args: ["--query-gpu=name", "--format=csv,noheader"] },
    ]);
  });

  test("returns null when nvidia-smi returns empty output or fails", async () => {
    const procDir = await makeTempDir();
    expect(await probeNvidiaDevice({ procDir, exec: async () => "  \n" })).toBeNull();
    expect(
      await probeNvidiaDevice({
        procDir,
        exec: async () => {
          throw new Error("ENOENT");
        },
      }),
    ).toBeNull();
  });

  test("under a custom procDir without exec, skips host nvidia-smi and reads optional nvidia-gpu-name.txt", async () => {
    const emptyProc = await makeTempDir();
    expect(await probeNvidiaDevice({ procDir: emptyProc })).toBeNull();
    expect(await probeNvidiaDevice({ procDir: join(emptyProc, "missing") })).toBeNull();

    const fixtureProc = await makeTempDir();
    await writeFile(join(fixtureProc, "nvidia-gpu-name.txt"), "NVIDIA GeForce RTX 5090\n");
    expect(await probeNvidiaDevice({ procDir: fixtureProc })).toBe("NVIDIA GeForce RTX 5090");
  });
});

describe("probeAmdDevice", () => {
  test("prefers DRM product_name when present on an AMD card", async () => {
    const root = await makeTempDir();
    const drmDir = join(root, "drm");
    const procDir = join(root, "proc");
    await mkdir(join(drmDir, "card0", "device"), { recursive: true });
    await writeFile(join(drmDir, "card0", "device", "vendor"), "0x10de\n");
    await writeFile(join(drmDir, "card0", "device", "product_name"), "Not AMD\n");

    await mkdir(join(drmDir, "card1", "device"), { recursive: true });
    await writeFile(join(drmDir, "card1", "device", "vendor"), "0x1002\n");
    await writeFile(join(drmDir, "card1", "device", "product_name"), "AMD Radeon RX 9070 XT\n");
    await mkdir(procDir, { recursive: true });
    await writeFile(
      join(procDir, "cpuinfo"),
      "processor\t: 0\nmodel name\t: AMD RYZEN AI MAX+ 395 w/ Radeon 8060S\n",
    );

    expect(await probeAmdDevice({ drmDir, procDir })).toBe("AMD Radeon RX 9070 XT");
  });

  test("falls back to Radeon part of /proc/cpuinfo model name when DRM product_name is absent", async () => {
    const root = await makeTempDir();
    const drmDir = join(root, "drm");
    const procDir = join(root, "proc");
    await mkdir(join(drmDir, "card1", "device"), { recursive: true });
    await writeFile(join(drmDir, "card1", "device", "vendor"), "0x1002\n");
    await mkdir(procDir, { recursive: true });
    await writeFile(
      join(procDir, "cpuinfo"),
      "processor\t: 0\nmodel name\t: AMD RYZEN AI MAX+ 395 w/ Radeon 8060S\n",
    );

    expect(await probeAmdDevice({ drmDir, procDir })).toBe("AMD Radeon 8060S");
  });

  test("returns null when neither DRM product_name nor a Radeon cpuinfo model name exists", async () => {
    const root = await makeTempDir();
    const drmDir = join(root, "drm");
    const procDir = join(root, "proc");
    await mkdir(drmDir, { recursive: true });
    await mkdir(procDir, { recursive: true });
    expect(await probeAmdDevice({ drmDir, procDir })).toBeNull();

    await writeFile(join(procDir, "cpuinfo"), "model name\t: AMD Ryzen 9 9950X 16-Core Processor\n");
    expect(await probeAmdDevice({ drmDir, procDir })).toBeNull();
  });
});

describe("readObservedUsage", () => {
  test("returns empty arrays and null devices on empty custom procDir and drmDir without spawning nvidia-smi", async () => {
    const emptyProc = await makeTempDir();
    const emptyDrm = await makeTempDir();
    const observed = await readObservedUsage({
      procDir: emptyProc,
      drmDir: emptyDrm,
      now: () => 2_000_000,
    });
    expect(observed).toEqual([
      { class: "emulators", device: null, names: [] },
      { class: "gpu-lmstudio", device: null, names: [] },
      { class: "gpu-nvidia", device: null, names: [] },
    ]);
  });

  test("returns entries in fixed order with device names and caches for ~5s to avoid spawning nvidia-smi every second", async () => {
    const procDir = await makeTempDir();
    const drmDir = await makeTempDir();
    await writeFile(
      join(procDir, "cpuinfo"),
      "model name\t: AMD RYZEN AI MAX+ 395 w/ Radeon 8060S\n",
    );
    let execCount = 0;
    let currentTime = 1_000_000;

    const exec = async (_cmd: string, args: readonly string[]): Promise<string> => {
      execCount += 1;
      if (args.includes("--query-gpu=name")) return "NVIDIA GeForce RTX 5090\n";
      return "";
    };
    const now = () => currentTime;

    expect(OBSERVED_CLASSES).toEqual(["emulators", "gpu-lmstudio", "gpu-nvidia"]);

    const first = await readObservedUsage({ procDir, drmDir, exec, now });
    expect(first).toEqual([
      { class: "emulators", device: null, names: [] },
      { class: "gpu-lmstudio", device: "AMD Radeon 8060S", names: [] },
      { class: "gpu-nvidia", device: "NVIDIA GeForce RTX 5090", names: [] },
    ]);
    expect(execCount).toBe(2);

    // 2s later: still cached.
    currentTime += 2_000;
    await readObservedUsage({ procDir, drmDir, exec, now });
    expect(execCount).toBe(2);

    // 6s later: cache expired, re-probes.
    currentTime += 4_000;
    await readObservedUsage({ procDir, drmDir, exec, now });
    expect(execCount).toBe(4);
  });
});
