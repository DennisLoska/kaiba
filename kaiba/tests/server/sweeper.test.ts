import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createClaudeStarter } from "../../server/ai/runs.ts";
import { loadConfig } from "../../server/config.ts";
import { createTrackedCli } from "../../server/sessions/processes.ts";
import { createSweeper, type Sweeper, type SweeperOptions } from "../../server/sweeper.ts";

const GATE = join(import.meta.dirname, "../../../bin/epic-gate");
const isLinux = process.platform === "linux";
const undo: (() => unknown)[] = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

const PROC = {
  ...{ id: "a".repeat(12), kind: "proc", name: "bun dev", folder: "example-app", owner: null, epic_id: null },
  ...{ pid: 4711, started_at: "2026-01-02T03:04:05.678Z", ended_at: null, reason: null, processes: [] },
  ...{ forced: false, problem: null },
};
const ended = { ...PROC, ended_at: "2026-01-02T04:04:05.678Z", reason: "session", processes: ["bun"] };
const answer = (data: object) =>
  JSON.stringify({ ok: true, data: { dry_run: false, running: [], ended: [], reported: [], recent: [], ...data } });

/** A clock that only moves by hand, and an `epic-gate` whose answers are written here. */
function setUp(options: Partial<SweeperOptions> = {}) {
  const calls: string[][] = [];
  const timers: { next: () => void; at: number }[] = [];
  let now = 0;
  const answers: (string | Error)[] = [];
  const sweeper = createSweeper({
    epicGate: "/gate",
    env: {},
    intervalMs: 60_000,
    dryRun: false,
    run: async (args) => {
      calls.push([...args]);
      const next = answers.shift() ?? answer({});
      if (next instanceof Error) throw next;
      return next;
    },
    schedule(next, ms) {
      const timer = { next, at: now + ms };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer), 1);
    },
    ...options,
  });
  const pass = async (ms: number) => {
    for (const end = now + ms; ; ) {
      // The end of a sweep sets the next timer.
      await Bun.sleep(0);
      const due = timers.filter(({ at }) => at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) return void (now = end);
      now = due.at;
      timers.splice(timers.indexOf(due), 1);
      due.next();
    }
  };
  return { sweeper, calls, timers, answers, pass };
}

test("sweeps at the start and then once a minute, until it stops", async () => {
  const { sweeper, calls, timers, pass } = setUp();
  expect(calls).toEqual([]);
  sweeper.start();
  sweeper.start();
  await pass(0);
  expect(calls).toEqual([["procs", "sweep"]]);
  await pass(59_999);
  expect(calls).toHaveLength(1);
  await pass(1);
  expect(calls).toHaveLength(2);
  await pass(300_000);
  expect(calls).toHaveLength(7);
  sweeper.stop();
  expect(timers).toEqual([]);
  await pass(300_000);
  expect(calls).toHaveLength(7);
});

test("never runs two sweeps at once, and starts no new one after a stop", async () => {
  const waiting: ((text: string) => void)[] = [];
  const { sweeper, timers, pass } = setUp({ run: () => new Promise((resolve) => waiting.push(resolve)) });
  sweeper.start();
  await pass(600_000);
  expect([waiting.length, timers.length]).toEqual([1, 0]);
  sweeper.stop();
  waiting[0]?.(answer({ running: [PROC] }));
  await pass(600_000);
  expect([waiting.length, timers.length]).toEqual([1, 0]);
});

test("says what it ended and what it only reports, and keeps that when a sweep fails", async () => {
  const log = spyOn(console, "log").mockImplementation(() => {});
  const error = spyOn(console, "error").mockImplementation(() => {});
  undo.push(() => log.mockRestore(), () => error.mockRestore());
  const { sweeper, answers, pass } = setUp();
  const unclear = { ...PROC, id: "b".repeat(12), problem: "nothing proves it" };
  answers.push(
    answer({ running: [PROC], ended: [ended], recent: [ended], reported: [unclear] }),
    new Error("no python"),
    new Error("no python"),
    "no JSON",
    answer({ running: [{ ...PROC, pid: "4711" }] }),
  );
  expect(sweeper.view()).toBeUndefined();
  sweeper.start();
  await pass(0);
  const found = { dry_run: false, running: [PROC], orphans: [], ended: [ended], reported: [unclear] };
  expect(sweeper.view()).toEqual(found as never);
  expect(log.mock.calls.flat()).toEqual([`kaiba: ended what was left of bun dev (${PROC.id}), as its session is over`]);
  await pass(4 * 60_000);
  expect(sweeper.view()).toEqual(found as never);
  expect(error).toHaveBeenCalledTimes(3);
});

test("a dry run asks for one, and shows what would end", async () => {
  const { sweeper, calls, answers, pass } = setUp({ dryRun: true });
  answers.push(answer({ dry_run: true, ended: [ended] }));
  sweeper.start();
  await pass(0);
  expect(calls).toEqual([["procs", "sweep", "--dry-run"]]);
  expect(sweeper.view()).toMatchObject({ dry_run: true, orphans: [ended], ended: [] } as never);
});

test("without epic-gate, it does nothing", async () => {
  const { sweeper, calls, timers, pass } = setUp({ epicGate: null });
  sweeper.start();
  await pass(600_000);
  expect([calls, timers, sweeper.view()]).toEqual([[], [], undefined]);
});

test("the settings, and the folder that both have to share", () => {
  const env = { PATH: process.env.PATH, HOME: "/tmp/nobody" };
  expect(loadConfig(env).sweep).toEqual({ intervalMs: 60_000, dryRun: false });
  expect(loadConfig({ ...env, KAIBA_SWEEP: "dry-run", KAIBA_SWEEP_SECONDS: "5" }).sweep).toEqual({
    intervalMs: 5_000,
    dryRun: true,
  });
  expect(() => loadConfig({ KAIBA_SWEEP: "off" })).toThrow("KAIBA_SWEEP must be on or dry-run");
  expect(() => loadConfig({ KAIBA_SWEEP_SECONDS: "0" })).toThrow("KAIBA_SWEEP_SECONDS");
  const gate = isLinux && Bun.which("python3") ? GATE : null;
  expect(loadConfig(env).epicGate).toBe(gate);
  expect(loadConfig({ ...env, XDG_STATE_HOME: "/tmp/state" }).epicGate).toBe(gate);
  // It would look into the folder of this host instead.
  for (const other of [{ KAIBA_AGENT_WORLD_DIR: "/tmp/other" }, { KAIBA_PROC_DIR: "/tmp/proc" }, { PATH: "/nowhere" }]) {
    expect(loadConfig({ ...env, ...other }).epicGate).toBeNull();
  }
});

// With the real `epic-gate` and processes that only sleep, in a state folder of their own.

/** What these tests read of the answers: `start` has the first two fields, and `procs` the last one. */
interface Answer {
  id: string;
  pid: number;
  running: { id: string; pid: number; name: string }[];
}

async function makeHost() {
  // Not below TMPDIR, whose path can be too long.
  const root = await mkdtemp("/tmp/kaiba-sweep-");
  undo.push(() => rm(root, { recursive: true, force: true }));
  const env = { PATH: process.env.PATH, HOME: root, XDG_STATE_HOME: root, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  const gate = async (...args: string[]) => {
    const child = Bun.spawn([GATE, ...args], { env, stdout: "pipe", stderr: "ignore" });
    return (JSON.parse(await new Response(child.stdout).text()) as { data: Answer }).data;
  };
  const agent = () => {
    const child = Bun.spawn(["/bin/sleep", "300"]);
    undo.push(() => child.kill("SIGKILL"));
    return child;
  };
  const record = async (id: string) =>
    JSON.parse(await readFile(join(root, "agent-world/procs", `${id}.json`), "utf8")) as { watcher: { pid: number } };
  const sweeper = (): Sweeper => {
    const made = createSweeper({ epicGate: GATE, env, intervalMs: 200, dryRun: false });
    undo.push(() => made.stop());
    made.start();
    return made;
  };
  undo.push(async () => {
    for (const { id } of (await gate("procs", "list")).running) await gate("procs", "stop", id);
  });
  return { root, env, gate, agent, record, sweeper };
}

const isAlive = (pid: number): boolean => {
  try {
    return !/^[ZX]/.test(readFileSync(`/proc/${pid}/stat`, "utf8").split(") ").at(-1) ?? "Z");
  } catch {
    return false;
  }
};

async function until<T>(what: () => T | Promise<T>): Promise<Exclude<T, false | null | undefined>> {
  for (const end = Date.now() + 20_000; ; await Bun.sleep(30)) {
    const got = await what();
    if (got) return got as Exclude<T, false | null | undefined>;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
  }
}

test.skipIf(!isLinux)("a restart of Kaiba loses no record and ends nothing with a living owner", async () => {
  const { gate, agent, record, sweeper } = await makeHost();
  const [lives, dies] = [agent(), agent()];
  const kept = await gate("start", "--session-pid", `${lives.pid}`, "--", "sleep", "301");
  const lost = await gate("start", "--session-pid", `${dies.pid}`, "--", "sleep", "302");

  const first = sweeper();
  await until(() => first.view()?.running.length === 2);
  first.stop();
  // While Kaiba is away, a session is killed, and the process that watches it, too.
  const watcher = (await record(lost.id)).watcher;
  process.kill(watcher.pid, "SIGKILL");
  await until(() => !isAlive(watcher.pid));
  dies.kill("SIGKILL");
  await dies.exited;
  expect(isAlive(lost.pid)).toBe(true);

  const second = sweeper();
  await until(() => second.view());
  expect(second.view()?.ended).toMatchObject([{ id: lost.id, reason: "session", processes: ["sleep"] }]);
  expect([isAlive(lost.pid), isAlive(kept.pid)]).toEqual([false, true]);
  await Bun.sleep(600);
  expect(second.view()?.running).toMatchObject([{ id: kept.id, name: "sleep" }]);
  expect(isAlive(kept.pid)).toBe(true);
}, 30_000);

test.skipIf(!isLinux)("a turn ends with a Kaiba that was killed, and with it what the turn has started", async () => {
  const { root, env } = await makeHost();
  const pids = join(root, "pids");
  const script = 'echo $$ >>"$0"; setsid sh -c \'echo $$ >>"$0"; exec sleep 303\' "$0" & cat >/dev/null; sleep 304';
  const body = `
    const { createTrackedCli } = await import(${JSON.stringify(join(import.meta.dirname, "../../server/sessions/processes.ts"))});
    await createTrackedCli(${JSON.stringify(GATE)})({
      command: "sh", args: ["-c", ${JSON.stringify(script)}, ${JSON.stringify(pids)}], cwd: ${JSON.stringify(root)},
      env: ${JSON.stringify(env)}, input: "hi", signal: new AbortController().signal, ownGroup: true });`;
  const kaiba = Bun.spawn([process.execPath, "--no-env-file", "-e", body], { env, stdout: "ignore", stderr: "ignore" });
  undo.push(() => kaiba.kill("SIGKILL"));
  const found = await until(async () => {
    const all = (await readFile(pids, "utf8").catch(() => "")).split("\n").filter(Boolean).map(Number);
    return all.length === 2 && all;
  });
  expect(found.every(isAlive)).toBe(true);
  kaiba.kill("SIGKILL");
  await until(() => !found.some(isAlive));
}, 30_000);

test.skipIf(!isLinux)("a turn through epic-gate has the same input, error and stop", async () => {
  const { root, env } = await makeHost();
  const run = createTrackedCli(GATE);
  const call = { command: "sh", cwd: root, env, ownGroup: true };
  const signal = new AbortController().signal;
  await run({ ...call, args: ["-c", `cat >${root}/in`], input: "-- $HOME", signal });
  expect(await readFile(join(root, "in"), "utf8")).toBe("-- $HOME");
  expect(run({ ...call, args: ["-c", "echo no quota >&2; exit 3"], signal })).rejects.toThrow(
    /^The agent ended with code 3\. .*no quota$/s,
  );
  const stop = new AbortController();
  const stopped = run({ ...call, args: ["-c", `echo $$ >${root}/pid; exec sleep 305`], signal: stop.signal });
  const pid = Number(await until(() => readFile(join(root, "pid"), "utf8").catch(() => "")));
  stop.abort();
  expect(stopped).rejects.toThrow("Kaiba stopped before the turn ended");
  await until(() => !isAlive(pid));
}, 30_000);

test.skipIf(!isLinux)("a turn is called after its program, without the folder of a person", async () => {
  const { root, env, gate } = await makeHost();
  const stop = new AbortController();
  const call = { command: "/bin/sh", cwd: root, env, ownGroup: true, signal: stop.signal };
  const turn = createTrackedCli(GATE)({ ...call, args: ["-c", "exec sleep 307"] }).catch(() => {});
  expect((await until(async () => (await gate("procs", "list")).running[0])).name).toBe("sh turn");
  stop.abort();
  await turn;
}, 30_000);

test.skipIf(!isLinux)("a run of the chat keeps its PID, and outlives Kaiba", async () => {
  const { root, env, gate } = await makeHost();
  await Bun.write(join(root, "claude"), `#!/bin/sh\necho "$@" >${root}/args\ncat >${root}/goal\nsleep 306\nexit 7\n`);
  await Bun.spawn(["chmod", "+x", join(root, "claude")]).exited;
  const start = createClaudeStarter({ ...env, PATH: `${root}:${env.PATH}` }, GATE);
  const outputPath = join(root, "run.log");
  const run = { id: "x", kind: "kaiba", folder: root, goal: "Fix it", sessionId: "s", outputPath } as const;
  const { pid, exited } = await start(run);
  await until(() => readFile(join(root, "goal"), "utf8").catch(() => ""));
  const [listed] = (await gate("procs", "sweep")).running;
  expect(listed).toMatchObject({ pid, name: "kaiba run" });
  const file = JSON.parse(await readFile(join(root, "agent-world/procs", `${listed?.id}.json`), "utf8"));
  expect(file.session).toBeNull();
  expect(await readFile(join(root, "args"), "utf8")).toBe("-p --permission-prompts none --session-id s\n");
  await gate("procs", "stop", listed?.id ?? "");
  expect(await exited).toBeNull();
  expect((await readdir(join(root, "agent-world/procs"))).filter((name) => name.endsWith(".log"))).toEqual([]);
}, 30_000);
