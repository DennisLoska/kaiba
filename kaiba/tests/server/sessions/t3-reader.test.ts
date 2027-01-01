import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { T3Reader } from "../../../server/sessions/t3-reader.ts";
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

test("shares a reading, also one that goes on, and tries again after an error", async () => {
  const { database, dir } = await setup();
  const clock = { now: 0 };
  const reader = new T3Reader(dir, { now: () => clock.now, ttlMs: 1_000 });
  database.thread("a", { updatedAt: iso(10) });
  const first = reader.read(Date.parse(iso(5)), ["a"]);
  expect(reader.read(Date.parse(iso(6)))).toBe(first);
  await first;
  expect(reader.read(Date.parse(iso(5)), ["a"])).toBe(first);
  // Neither an earlier time nor another ID is in it.
  expect(reader.read(Date.parse(iso(5)), ["b"])).not.toBe(first);
  clock.now = 1_000;
  const unlock = lockDatabase(database.path);
  expect(reader.read(0)).rejects.toThrow("locked");
  await reader.read(0).catch(() => {});
  unlock();
  expect((await reader.read(0))?.threads).toHaveLength(1);
}, 30_000);

test("somebody in a hurry gets the last reading", async () => {
  const { database, reader } = await setup();
  database.thread("a", { updatedAt: iso(10) });
  expect(reader.readSoon(0, [], 0)).rejects.toThrow("takes long");
  expect((await reader.readSoon(0, [], 30_000)).isLate).toBe(false);
  const late = await reader.readSoon(0, [], 0);
  expect([late.isLate, late.reading?.threads.length]).toEqual([true, 1]);
  // That one does not say anything about other threads.
  expect(reader.readSoon(0, ["b"], 0)).rejects.toThrow("takes long");
  await reader.read(0, ["b"]);
});

test("without a database there is no reading, and a stop ends one", async () => {
  const { dir, reader } = await setup();
  expect(await new T3Reader(join(dir, "missing")).read(0)).toBeNull();
  const reading = reader.read(0);
  await Bun.sleep(5);
  reader.stop();
  await reading.then(() => {}, (error) => expect(String(error)).toContain("abort"));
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
