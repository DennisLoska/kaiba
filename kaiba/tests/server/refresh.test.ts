import { expect, test } from "bun:test";
import { createRefresher } from "../../server/refresh.ts";

function setup() {
  const steps: string[] = [];
  const clock = { now: Date.parse("2026-01-05T10:00:00.000Z") };
  const truth = { hold: Promise.resolve() };
  const step = async (name: string) => void steps.push(name);
  const refresh = createRefresher({
    db: { openEpicIds: () => ["a", "b"], getEpicMeta: () => ({ last_seq: 7 }) as never },
    ingestor: { pollOnce: () => step("ingest") },
    sessions: { forgetCheckouts: () => void steps.push("sessions") },
    truth: {
      refreshNow: async () => {
        await truth.hold;
        await step("truth");
      },
    },
    waits: { refreshNow: () => step("waits") },
    streamHub: { publishEpicChanged: (id, seq) => void steps.push(`${id}:${seq}`) },
    now: () => clock.now,
  });
  return { refresh, steps, clock, truth };
}

const ALL = ["ingest", "ingest", "sessions", "truth", "waits", "a:7", "b:7"];

test("reads everything in order, and then tells the pages", async () => {
  const { refresh, steps } = setup();
  expect(await refresh()).toEqual({ ok: true, refreshed_at: "2026-01-05T10:00:00.000Z" });
  expect(steps).toEqual(ALL);
});

test("callers share one that goes on, and one that has just ended", async () => {
  const { refresh, steps, clock, truth } = setup();
  const gate = Promise.withResolvers<void>();
  truth.hold = gate.promise;
  const both = [refresh(), refresh()];
  gate.resolve();
  const [first, second] = await Promise.all(both);
  expect(first).toBe(second as never);
  clock.now += 4_999;
  expect(await refresh()).toEqual(first as never);
  expect(steps).toEqual(ALL);
  clock.now += 1;
  expect((await refresh()).refreshed_at).toBe("2026-01-05T10:00:05.000Z");
  expect(steps).toEqual([...ALL, ...ALL]);
});

test("one that fails does not count as the last one", async () => {
  const { refresh, steps, truth } = setup();
  truth.hold = Promise.reject(new Error("The database is gone"));
  await expect(refresh()).rejects.toThrow("The database is gone");
  truth.hold = Promise.resolve();
  steps.length = 0;
  await refresh();
  expect(steps).toEqual(ALL);
});
