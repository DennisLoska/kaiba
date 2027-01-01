import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { T3Reader, type T3Reading, t3ReaderOf } from "../../../server/sessions/t3-reader.ts";
import { lockDatabase, makeTempDir } from "./helpers.ts";
import { T3Database } from "./t3-database.ts";

const iso = (minute: number) => new Date(Date.parse("2026-01-05T10:00:00.000Z") + minute * 60_000).toISOString();

const open: T3Database[] = [];
afterEach(() => {
  for (const database of open.splice(0)) database.close();
});
async function setup() {
  const dir = join(await makeTempDir(), "userdata");
  const database = new T3Database(dir);
  open.push(database);
  return { dir, database, reader: new T3Reader(dir, { ttlMs: 0 }) };
}

test("reads the recent threads, and older ones and subagents only by their ID", async () => {
  const { database, reader } = await setup();
  database
    .thread("new", { updatedAt: iso(10), worktree: "/trees/43", branch: "feat/43-store", launchedFrom: "boss", natives: ["claudeAgent:x", "codex:y"] })
    .thread("old", { updatedAt: iso(1) })
    .thread("sub", { updatedAt: iso(10), subagentOf: "new" });
  const read = async (ids: string[]) => (await reader.read(Date.parse(iso(5)), ids))?.threads ?? [];
  expect(await read([])).toMatchObject([
    { id: "new", isSubagent: false, worktree: "/trees/43", branch: "feat/43-store", launchedFrom: "boss", natives: ["codex:y", "claudeAgent:x"], run: null },
  ]);
  const byId = await read(["old", "sub", "none"]);
  expect(byId.map(({ id }) => id).sort()).toEqual(["new", "old", "sub"]);
  expect(byId.find(({ id }) => id === "sub")).toMatchObject({ isSubagent: true, launchedFrom: "new" });
});

test("a question of a finished run is ignored, and one without a text is a permission", async () => {
  const { database, reader } = await setup();
  const finished = database.thread("a").run("a", { status: "completed", endedAt: iso(2) });
  database.ask("a", finished, iso(1), [{ question: "Stale?" }]);
  const runs = database.thread("b").run("b");
  database.ask("b", runs, iso(3));
  database.ask("b", runs, iso(4), [{ question: "Later?" }]);
  const byId = (await reader.read(0))?.byId;
  expect(byId?.get("a")?.question).toBeNull();
  // The one that waits the longest comes first.
  expect(byId?.get("b")?.question).toMatchObject({ askedAt: iso(3), questions: [] });
});

test("one reading at a time is enough for everybody", async () => {
  const { database, dir } = await setup();
  const clock = { now: Date.parse(iso(60)) };
  const reader = new T3Reader(dir, { now: () => clock.now, ttlMs: 1_000 });
  database.thread("a", { updatedAt: iso(10) }).thread("old", { updatedAt: iso(1) }).thread("older", { updatedAt: iso(1) });
  const since = Date.parse(iso(5));
  const first = reader.read(since);
  const [one, same, later, old, older, none] = await Promise.all([
    first,
    reader.read(since),
    reader.read(Date.parse(iso(6))),
    reader.read(since, ["old"]),
    reader.read(since, ["older"]),
    reader.read(since, ["none"]),
  ]);
  expect([same === one, later === one]).toEqual([true, true]);
  // Those that it was not enough for share the next one.
  expect([old === one, older === old, none === old]).toEqual([false, true, true]);
  expect([...(old?.byId.keys() ?? [])].sort()).toEqual(["a", "old", "older"]);
  // A thread that is in there does not have to be asked for by its ID.
  expect(await reader.read(since, ["a", "none"])).toBe(old as T3Reading);
  expect(await reader.read(Date.parse(iso(0)))).not.toBe(old as T3Reading);
}, 30_000);

test("tries again after an error", async () => {
  const { database, reader } = await setup();
  database.thread("a", { updatedAt: iso(10) });
  const unlock = lockDatabase(database.path);
  await expect(reader.read(0)).rejects.toThrow("locked");
  unlock();
  expect((await reader.read(0))?.threads).toHaveLength(1);
}, 30_000);

test("an error is shared, too, so a locked database does not hold up each caller anew", async () => {
  const { database, dir } = await setup();
  const clock = { now: Date.parse(iso(60)) };
  const reader = new T3Reader(dir, { now: () => clock.now, ttlMs: 1_000 });
  database.thread("a", { updatedAt: iso(10) });
  const unlock = lockDatabase(database.path);
  const first = reader.read(0);
  await expect(first).rejects.toThrow("locked");
  unlock();
  // Also for somebody who asks for more.
  clock.now += 999;
  expect(await reader.read(0, ["b"]).catch((error) => error)).toBe(await first.catch((error) => error));
  clock.now += 1;
  expect((await reader.read(0))?.threads).toHaveLength(1);
}, 30_000);

test("a clock that was set back does not keep an error", async () => {
  const { database, dir } = await setup();
  const clock = { now: Date.parse(iso(60)) };
  const reader = new T3Reader(dir, { now: () => clock.now, ttlMs: 1_000 });
  expect((await reader.read(0))?.threads).toHaveLength(0);
  clock.now += 1_000;
  const unlock = lockDatabase(database.path);
  await expect(reader.read(0)).rejects.toThrow("locked");
  unlock();
  clock.now = Date.parse(iso(0));
  expect((await reader.read(0))?.threads).toHaveLength(0);
}, 30_000);

test("somebody in a hurry gets the last reading", async () => {
  const { database, reader } = await setup();
  database.thread("a", { updatedAt: iso(10) });
  await expect(reader.readSoon(0, [], 0)).rejects.toThrow("takes long");
  expect((await reader.readSoon(0, [], 30_000)).isLate).toBe(false);
  const late = await reader.readSoon(0, [], 0);
  expect([late.isLate, late.reading?.threads.length]).toEqual([true, 1]);
  // That one does not say anything about other threads.
  await expect(reader.readSoon(0, ["b"], 0)).rejects.toThrow("takes long");
  await reader.read(0, ["b"]);
});

test("without a database there is no reading, and a closed reader starts none", async () => {
  const { dir, reader } = await setup();
  expect(await new T3Reader(join(dir, "missing")).read(0)).toBeNull();
  const reading = reader.read(0).catch((error) => error);
  await Bun.sleep(5);
  reader.close();
  expect(await reading).toBeInstanceOf(Error);
  await expect(reader.read(0)).rejects.toThrow("stopping");
  // The next server of this process gets a new one.
  const shared = t3ReaderOf(dir);
  expect(t3ReaderOf(dir)).toBe(shared);
  shared.close();
  expect(t3ReaderOf(dir)).not.toBe(shared);
});

test("a database with 30,000 threads does not stop the server", async () => {
  const { database, reader } = await setup();
  const prs = [{ repository: "example/app", number: 51, url: "https://github.com/example/app/pull/51", snapshot: { state: "open" } }];
  database.db.transaction(() => {
    for (let n = 0; n < 30_000; n += 1) {
      database
        .thread(`t${n}`, { updatedAt: iso(10), worktree: `/trees/${n}`, branch: `feat/${n}-x`, prs, natives: [`codex:n${n}`] })
        .run(`t${n}`, { status: "completed", endedAt: iso(9) });
    }
  })();
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last - 2);
    last = now;
  }, 2);
  const started = performance.now();
  const reading = await reader.read(0);
  const took = performance.now() - started;
  clearInterval(timer);
  console.log(`30,000 threads: read in ${took.toFixed(0)} ms, the server stopped for at most ${longest.toFixed(1)} ms`);
  expect(reading?.threads).toHaveLength(30_000);
  expect(longest).toBeLessThan(100);
  // A busy host can stop any process for that long.
}, { timeout: 60_000, retry: 2 });
