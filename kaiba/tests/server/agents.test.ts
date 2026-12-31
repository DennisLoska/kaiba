import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeRunningAgents, readRunningAgents } from "../../server/agents.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-agents-test-"));
  tempDirs.push(dir);
  return dir;
}

async function addProc(procDir: string, pid: number, name: string, parent = 1, state = "S") {
  const dir = join(procDir, String(pid));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "stat"), `${pid} (${name}) ${state} ${parent} ${pid} ${pid} 0 -1 0\n`);
}

const counts = async (agents: ReturnType<typeof probeRunningAgents>) =>
  (await agents).map(({ provider, running }) => [provider, running]);

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

test("counts agents by the exact name of their process", async () => {
  const procDir = await makeTempDir();
  await addProc(procDir, 10, "claude");
  await addProc(procDir, 11, "claude");
  await addProc(procDir, 12, "agy");
  await addProc(procDir, 13, "opencode");
  await addProc(procDir, 14, "opencode.exe");
  await addProc(procDir, 15, "opencode-pty");
  await addProc(procDir, 16, "a) S 1 (codex");
  await addProc(procDir, 17, "constructor");
  // A process whose arguments name an agent is not one, and arguments are never read.
  await addProc(procDir, 18, "bash");
  await writeFile(join(procDir, "18", "cmdline"), "bash\0-c\0codex --api-key secret\0");
  await mkdir(join(procDir, "19"));
  await writeFile(join(procDir, "stat"), "cpu 1 2 3\n");

  const agents = await probeRunningAgents(procDir);
  expect(agents).toEqual([
    { provider: "antigravity", running: 1 },
    { provider: "claudeAgent", running: 2 },
    { provider: "codex", running: 0 },
    { provider: "opencode", running: 2 },
  ]);
  expect(JSON.stringify(agents)).not.toContain("secret");
});

test("counts an agent and its helper once, and no dead process", async () => {
  const procDir = await makeTempDir();
  await addProc(procDir, 20, "codex");
  await addProc(procDir, 21, "codex", 20);
  await addProc(procDir, 22, "codex", 1, "Z");
  // An agent that another provider started is an agent of its own.
  await addProc(procDir, 23, "claude", 20);
  expect(await counts(probeRunningAgents(procDir))).toEqual([
    ["antigravity", 0],
    ["claudeAgent", 1],
    ["codex", 1],
    ["opencode", 0],
  ]);
});

test("is unknown, not zero, when the processes cannot be read", async () => {
  const procDir = join(await makeTempDir(), "missing");
  expect(await counts(probeRunningAgents(procDir))).toEqual([
    ["antigravity", null],
    ["claudeAgent", null],
    ["codex", null],
    ["opencode", null],
  ]);
});

test("scans at most once in five seconds", async () => {
  const procDir = await makeTempDir();
  const codex = async (now: number) =>
    (await readRunningAgents({ procDir, now: () => now })).find(
      ({ provider }) => provider === "codex",
    )?.running;
  expect(await codex(1_000)).toBe(0);
  await addProc(procDir, 30, "codex");
  expect(await codex(5_999)).toBe(0);
  expect(await codex(6_000)).toBe(1);
});
