import { afterEach, beforeEach, expect, type Mock, spyOn, test } from "bun:test";
import { withOrigin } from "../../../src/shared/origin.ts";
import { appendFile, mkdir, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createActionStore, type ActionStoreOptions } from "../../../server/ai/actions.ts";
import { createClaudeStarter, readOutputTail } from "../../../server/ai/runs.ts";
import { ACTION_ID_PATTERN, type ActionView } from "../../../src/shared/ai.ts";
import { until } from "../sessions/helpers.ts";
import { EPIC, fakeClaude, fakeStarter, git, makeWorld, readText, removeTempDirs, REPO } from "./helpers.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UNKNOWN = "f".repeat(32);

let logged: Mock<typeof console.error>;
beforeEach(() => {
  logged = spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => logged.mockRestore());
afterEach(removeTempDirs);

async function setUp(extra: Partial<ActionStoreOptions> = {}) {
  const world = await makeWorld();
  const fake = fakeStarter();
  let now = Date.parse("2027-01-01T10:00:00.000Z");
  const options: ActionStoreOptions = {
    db: world.db,
    env: world.env,
    runsDir: world.runsDir,
    procDir: "/proc",
    starter: fake.starter,
    now: () => now,
    ...extra,
  };
  const store = createActionStore(options);
  const propose = async (goal = "Fix the login", on = store): Promise<ActionView> => {
    const result = await on.propose({ kind: "oneshot", repo: REPO, goal });
    if (!result.ok) throw new Error(result.error);
    return result.value;
  };
  const wait = (ms: number) => {
    now += ms;
  };
  return { ...world, fake, options, store, propose, wait };
}

test("a proposal starts nothing and shows exactly what will run", async () => {
  const { store, propose, fake, folder } = await setUp();
  const goal = "Fix the login\n\n$(touch x); --help";
  const action = await propose(goal);
  expect(action.id).toMatch(ACTION_ID_PATTERN);
  expect(action).toEqual({
    id: action.id,
    kind: "oneshot",
    repo: REPO,
    folder,
    goal,
    state: "pending",
    expiresAt: "2027-01-01T10:10:00.000Z",
  });
  expect(store.get(action.id)).toEqual(action);
  expect((await propose()).id).not.toBe(action.id);
  expect(fake.runs).toEqual([]);
});

test("rejects a bad goal, an unknown repo and a repo without its checkout", async () => {
  const { store, folder, fake, home } = await setUp();
  const propose = (repo: unknown, goal: unknown = "Fix it") => store.propose({ kind: "kaiba", repo, goal });
  for (const repo of ["example/other", "../app", "example", 5, undefined, `${REPO}/x`]) {
    expect((await propose(repo)).ok, `${repo}`).toBe(false);
  }
  expect((await propose(REPO, "a\u202eb")).ok).toBe(false);
  expect((await propose("Example/App")).ok).toBe(true);
  for (const remote of [
    "https://github.com/example/app",
    "https://user:secret@github.com/Example/App.git/",
    "ssh://git@github.com/example/app.git",
    "ssh://git@ssh.github.com:443/example/app.git",
  ]) {
    git(folder, "remote", "set-url", "origin", remote);
    expect((await propose(REPO)).ok, remote).toBe(true);
  }
  for (const remote of [
    "git@github.com:example/other.git",
    "git@github.com:evil/example/app.git",
    "https://github.com.evil.example/example/app.git",
    "https://evil.example/github.com/example/app.git",
    "git@evil.example:example/app.git",
    "/srv/example/app",
  ]) {
    git(folder, "remote", "set-url", "origin", remote);
    const result = await propose(REPO);
    expect(result.ok, remote).toBe(false);
  }
  git(folder, "remote", "remove", "origin");
  expect((await propose(REPO)).ok).toBe(false);
  await rename(folder, join(home, "moved"));
  expect((await propose(REPO)).ok).toBe(false);
  expect(fake.runs).toEqual([]);
});

test("a bare repo has no folder to work in", async () => {
  const { store, folder, db, home } = await setUp();
  git(home, "clone", "-q", "--bare", folder, "bare.git");
  const bare = join(home, "bare.git");
  git(bare, "remote", "set-url", "origin", `git@github.com:${REPO}.git`);
  const meta = db.getEpicMeta(EPIC);
  const source_dir = join(bare, "info", "epics", EPIC);
  const inBare = createActionStore({
    db: { listEpics: () => db.listEpics(), getEpicMeta: () => meta && { ...meta, source_dir } },
    env: { PATH: join(home, "bin") },
    runsDir: null,
    procDir: "/proc",
  });
  const proposal = { kind: "kaiba", repo: REPO, goal: "Fix it" } as const;
  expect((await store.propose(proposal)).ok).toBe(true);
  expect((await inBare.propose(proposal)).ok).toBe(false);
});

test("two clicks at once start one run", async () => {
  const { store, propose, fake, folder } = await setUp();
  const action = await propose();
  const answers = await Promise.all([store.confirm(action.id), store.confirm(action.id)]);
  expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
  expect(fake.runs).toHaveLength(1);
  expect(fake.runs[0]).toMatchObject({ id: action.id, kind: "oneshot", folder, goal: action.goal });
  const running = store.get(action.id);
  expect(running?.state).toBe("running");
  expect(running?.sessionId).toMatch(UUID);
  expect(running?.sessionId).toBe(fake.runs[0]?.sessionId);
  expect((await store.confirm(action.id)).status).toBe(409);
  expect(store.dismiss(action.id).status).toBe(409);
  fake.runs[0]?.end(0);
  await until(() => store.get(action.id)?.state === "finished", "the end of the run");
  expect((await store.confirm(action.id)).status).toBe(409);
  expect(fake.runs).toHaveLength(1);
});

test("an unknown, dismissed or expired action starts nothing", async () => {
  const { store, propose, fake, wait } = await setUp();
  expect((await store.confirm(UNKNOWN)).status).toBe(404);
  expect(store.dismiss(UNKNOWN).status).toBe(404);
  expect(store.get(UNKNOWN)).toBeNull();
  expect(store.get("__proto__")).toBeNull();

  const dismissed = await propose();
  expect(store.dismiss(dismissed.id)).toMatchObject({ status: 200, action: { state: "dismissed" } });
  expect((await store.confirm(dismissed.id)).status).toBe(409);
  expect(store.dismiss(dismissed.id).status).toBe(409);

  const late = await propose();
  wait(10 * 60_000 - 1);
  expect(store.get(late.id)?.state).toBe("pending");
  wait(1);
  expect(store.get(late.id)?.state).toBe("expired");
  expect((await store.confirm(late.id)).status).toBe(409);
  expect(store.dismiss(late.id).status).toBe(409);
  expect(fake.runs).toEqual([]);
});

test("at the limit, the action stays pending", async () => {
  const { store, propose, fake } = await setUp({ maxRuns: 2 });
  const actions = await Promise.all([propose(), propose(), propose()]);
  const answers = await Promise.all(actions.map(({ id }) => store.confirm(id)));
  expect(answers.map(({ status }) => status)).toEqual([200, 200, 429]);
  const last = actions[2]?.id ?? "";
  expect(store.get(last)?.state).toBe("pending");
  // The two start at the same time, so either can be the first of the starter.
  fake.runs.find(({ id }) => id === actions[0]?.id)?.end(0);
  await until(() => store.get(actions[0]?.id ?? "")?.state === "finished", "the end of the run");
  expect((await store.confirm(last)).status).toBe(200);
  expect(fake.runs).toHaveLength(3);
});

test("another checkout at the click is a conflict", async () => {
  const { store, propose, fake, folder, home } = await setUp();
  const action = await propose();
  git(folder, "remote", "set-url", "origin", "git@github.com:example/other.git");
  expect((await store.confirm(action.id)).status).toBe(409);
  expect(store.get(action.id)?.state).toBe("failed");
  git(folder, "remote", "set-url", "origin", `git@github.com:${REPO}.git`);
  // It was used, although nothing ran.
  expect((await store.confirm(action.id)).status).toBe(409);

  const moved = await propose();
  await rename(folder, join(home, "moved"));
  expect((await store.confirm(moved.id)).status).toBe(409);
  expect(fake.runs).toEqual([]);
});

test("a start that fails keeps the action used and hides secrets", async () => {
  const { store, propose, fake } = await setUp();
  const action = await propose();
  const secret = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");
  fake.failWith(new Error(`no start with ${secret}`));
  const answer = await store.confirm(action.id);
  expect(answer).toMatchObject({ status: 200, action: { state: "failed" } });
  expect(JSON.stringify([answer, store.get(action.id), logged.mock.calls])).not.toContain(secret);
  fake.failWith(null);
  expect((await store.confirm(action.id)).status).toBe(409);
  expect(fake.runs).toEqual([]);
});

test("nothing starts when its record cannot be written", async () => {
  const { store, propose, fake, runsDir } = await setUp();
  const action = await propose();
  await writeFile(runsDir, "no folder");
  expect(await store.confirm(action.id)).toMatchObject({ status: 200, action: { state: "failed" } });
  expect(fake.runs).toEqual([]);
});

test("Claude Code gets the goal only on stdin, in the checkout, without a shell", async () => {
  const { store, propose, env, bin, home, folder, runsDir } = await setUp({ starter: undefined });
  const out = join(home, "out");
  await fakeClaude(bin, out);
  const goal = "$(touch x); --help\n`touch y`";
  const action = await propose(goal);
  const answer = await store.confirm(action.id);
  expect(answer.status).toBe(200);
  await until(() => store.get(action.id)?.state === "finished", "the end of the run");
  const sessionId = store.get(action.id)?.sessionId ?? "";
  expect((await readText(`${out}.args`)).trim().split("\n")).toEqual([
    "-p", "--permission-prompts", "none", "--session-id", sessionId,
  ]);
  expect((await readText(`${out}.cwd`)).trim()).toBe(folder);
  const [command, instruction] = (await readText(`${out}.stdin`)).split(`/oneshot ${withOrigin("assistant", goal)}\n\n`);
  expect(command).toBe("");
  expect(instruction).toContain("new worktree");
  expect((await readdir(folder)).sort()).toEqual([".git"]);
  expect(await readText(`${out}.env`)).toContain(`PATH=${env.PATH}`);
  for (const name of await readdir(runsDir)) {
    expect(name).toMatch(new RegExp(`^${action.id}\\.(?:json|log)$`));
    expect((await stat(join(runsDir, name))).mode & 0o777).toBe(0o600);
  }
});

test("a run that fails shows the end of its stderr without secrets", async () => {
  const { store, propose, bin, home } = await setUp({ starter: undefined });
  await fakeClaude(
    bin,
    join(home, "out"),
    `echo "$(/usr/bin/head -c 9000 /dev/zero | /usr/bin/tr '\\0' x)" >&2
echo "DB_PASSWORD=hunter2" >&2
echo "No such skill" >&2
exit 3`,
  );
  const action = await propose();
  await store.confirm(action.id);
  await until(() => store.get(action.id)?.state === "failed", "the end of the run");
  const error = store.get(action.id)?.error ?? "";
  expect(error).toContain("code 3");
  expect(error).toContain("No such skill");
  expect(error).not.toContain("hunter2");
  expect(error.length).toBeLessThan(500);
});

test("a run that fails can also say so on stdout, as without a login", async () => {
  const { store, propose, bin, home, runsDir } = await setUp({ starter: undefined });
  await fakeClaude(
    bin,
    join(home, "out"),
    `echo "DB_PASSWORD=hunter2"
echo "Not logged in · Please run /login"
exit 1`,
  );
  const action = await propose();
  await store.confirm(action.id);
  await until(() => store.get(action.id)?.state === "failed", "the end of the run");
  const error = store.get(action.id)?.error ?? "";
  expect(error).toContain("code 1");
  expect(error).toContain("Not logged in · Please run /login");
  expect(error).not.toContain("hunter2");
  for (const name of await readdir(runsDir)) {
    expect((await stat(join(runsDir, name))).mode & 0o777).toBe(0o600);
  }
});

test("a run that ends well shows nothing of what it wrote", async () => {
  const { store, propose, bin, home } = await setUp({ starter: undefined });
  await fakeClaude(bin, join(home, "out"), 'echo "All done"; echo "A warning" >&2');
  const action = await propose();
  await store.confirm(action.id);
  await until(() => store.get(action.id)?.state === "finished", "the end of the run");
  expect(JSON.stringify(store.get(action.id))).not.toMatch(/All done|A warning/);
});

test("without Claude Code on the PATH, the start fails", async () => {
  const { store, propose } = await setUp({ starter: undefined });
  const answer = await store.confirm((await propose()).id);
  expect(answer).toMatchObject({ status: 200, action: { state: "failed" } });
  expect(JSON.stringify(answer)).toContain("PATH of Kaiba");
});

test("never runs a `claude` from the checkout through a relative folder on the PATH", async () => {
  const { home, folder } = await setUp();
  await fakeClaude(home, join(home, "out"));
  const before = process.cwd();
  process.chdir(home);
  try {
    const start = createClaudeStarter({ PATH: "." });
    const run = { id: UNKNOWN, kind: "kaiba", folder, goal: "x", sessionId: crypto.randomUUID(), outputPath: null } as const;
    const started = await start(run).then(({ exited }) => exited, (error: Error) => error.message);
    expect(started).toContain("PATH of Kaiba");
  } finally {
    process.chdir(before);
  }
});

test("runs from before a restart count until they end, and a reused PID does not", async () => {
  const { options, propose, home, bin, runsDir, store } = await setUp({ starter: undefined, maxRuns: 1 });
  const gate = join(home, "gate");
  await fakeClaude(bin, join(home, "out"), `while [ ! -e "${gate}" ]; do /bin/sleep 0.05; done`);
  const action = await propose();
  await store.confirm(action.id);
  expect(store.get(action.id)?.state).toBe("running");
  const recordPath = join(runsDir, `${action.id}.json`);
  const record = await readText(recordPath);

  const next = createActionStore(options);
  expect(next.get(action.id)).toMatchObject({ state: "running", goal: action.goal });
  expect((await next.confirm((await propose("Next", next)).id)).status).toBe(429);

  // The same PID with another start time is another process.
  await writeFile(recordPath, record.replace(/"startTime":"\d+"/, '"startTime":"1"'));
  const reused = createActionStore(options);
  expect(reused.get(action.id)?.state).toBe("ended");

  await writeFile(recordPath, record);
  await writeFile(gate, "");
  await until(() => next.get(action.id)?.state === "ended", "the end of the run");
  const last = await propose("Next", next);
  expect((await next.confirm(last.id)).status).toBe(200);
  await until(() => next.get(last.id)?.state === "finished", "the end of the last run");
  await until(() => store.get(action.id)?.state === "finished", "the end of the run for its starter");
});

test("keeps only the latest records and ignores files that are none", async () => {
  const { store, propose, fake, runsDir, options } = await setUp({ maxRuns: 13 });
  await mkdir(runsDir, { recursive: true });
  await writeFile(join(runsDir, "notes.txt"), "keep");
  await writeFile(join(runsDir, `${UNKNOWN}.json`), "{broken");
  const run = async () => {
    const { id } = await propose();
    await store.confirm(id);
    await appendFile(join(runsDir, `${id}.log`), "");
    fake.runs.find((started) => started.id === id)?.end(0);
    await until(() => store.get(id)?.state === "finished", "the end of a run");
    return id;
  };
  const ids = [await run()];
  // Each one asks Git four times, so many at a time keep the test short.
  for (let n = 0; n < 4; n += 1) ids.push(...(await Promise.all(Array.from({ length: 13 }, run))));
  expect(store.get(ids[0] ?? "")).toBeNull();
  expect(store.get(ids[52] ?? "")?.state).toBe("finished");
  const names = await readdir(runsDir);
  expect(names.filter((name) => name.endsWith(".json"))).toHaveLength(51);
  expect(names.filter((name) => name.endsWith(".log"))).toHaveLength(50);
  expect(names).toContain("notes.txt");
  const next = createActionStore(options);
  expect(next.get(UNKNOWN)).toBeNull();
  expect(next.get(ids[52] ?? "")?.state).toBe("finished");
});

test("keeps at most 100 proposals", async () => {
  const { store, propose } = await setUp();
  const first = await propose();
  // Each one asks Git twice, so ten at a time keep the test short.
  for (let n = 0; n < 10; n += 1) await Promise.all(Array.from({ length: 10 }, () => propose()));
  expect(store.get(first.id)).toBeNull();
});

test("without a folder for the records, runs are only in memory", async () => {
  const { propose, fake, options } = await setUp();
  const store = createActionStore({ ...options, runsDir: null });
  const action = await propose("Fix it", store);
  expect((await store.confirm(action.id)).status).toBe(200);
  expect(fake.runs[0]?.outputPath).toBeNull();
  await rm(options.runsDir ?? "", { recursive: true, force: true });
});

test("the real starter needs Claude Code and gives its PID", async () => {
  const { env, bin, home, folder } = await setUp();
  await fakeClaude(bin, join(home, "out"), `/bin/cat "/proc/$$/stat" > "${join(home, "out.stat")}"\nexit 7`);
  const run = { id: UNKNOWN, kind: "kaiba", folder, goal: "x", sessionId: crypto.randomUUID(), outputPath: null } as const;
  const started = await createClaudeStarter(env)(run);
  expect(started.pid).toBeGreaterThan(1);
  expect(await started.exited).toBe(7);
  expect(await readText(join(home, "out.stdin"))).toStartWith(`/kaiba ${withOrigin("assistant", "x")}\n\n`);
  // It leads its own process group and session, so a signal to those of Kaiba does not reach it.
  const [, , , , group, session] = (await readText(join(home, "out.stat"))).split(" ");
  expect([group, session]).toEqual([`${started.pid}`, `${started.pid}`]);
});

test("the unit lets runs outlive Kaiba, and Kaiba outlive a run without memory", async () => {
  const unit = (await readText(join(import.meta.dirname, "../../../deploy/kaiba.service"))).split("\n");
  expect(unit.filter((line) => line.startsWith("KillMode="))).toEqual(["KillMode=process"]);
  expect(unit.filter((line) => line.startsWith("OOMPolicy="))).toEqual(["OOMPolicy=continue"]);
});

test("a run never writes its output to a file that is already there", async () => {
  const { env, bin, home, folder } = await setUp();
  await fakeClaude(bin, join(home, "out"), "echo new >&2");
  const outputPath = join(home, "run.log");
  await writeFile(outputPath, "old");
  const run = { id: UNKNOWN, kind: "kaiba", folder, goal: "x", sessionId: crypto.randomUUID(), outputPath } as const;
  const started = await createClaudeStarter(env)(run).then(({ exited }) => exited, (error: Error) => error.message);
  expect(started).toContain("EEXIST");
  expect(await readText(outputPath)).toBe("old");
});

test("the end of the output is never read through a symlink", async () => {
  const { home } = await setUp();
  const target = join(home, "target");
  await writeFile(target, "private");
  await symlink(target, join(home, "run.log"));
  expect(readOutputTail(target)).toBe("private");
  expect(readOutputTail(join(home, "run.log"))).toBe("");
});
