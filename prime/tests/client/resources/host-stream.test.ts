import { expect, test } from "bun:test";
import type { SystemSnapshot } from "@pelen/kit/system";
import {
  hostClient,
  type HostStatus,
  withOwnGpuIndexes,
} from "../../../src/client/resources/host-stream.ts";

const reading = (timestamp: number) => ({ timestamp, gpus: [] }) as unknown as SystemSnapshot;

/** Collects `count` readings of a stream whose connections behave as listed, then aborts. */
async function follow(
  connections: ((signal: AbortSignal) => AsyncGenerator<SystemSnapshot>)[],
  count: number,
) {
  const statuses: HostStatus[] = [];
  let opened = 0;
  const client = hostClient({
    onStatus: (status) => statuses.push(status),
    retryMs: 1,
    silenceMs: 20,
    client: {
      snapshot: async () => reading(0),
      stream: (signal) => {
        const connection = connections[opened++];
        if (!connection || !signal) throw new Error("no more connections");
        return connection(signal);
      },
    },
  });
  const stop = new AbortController();
  const seen: number[] = [];
  for await (const { timestamp } of client.stream?.(stop.signal) ?? []) {
    seen.push(timestamp);
    if (seen.length === count) stop.abort();
  }
  return { seen, statuses, opened };
}

test("connects again after the stream ends, fails or goes silent", async () => {
  const { seen, statuses, opened } = await follow(
    [
      async function* () {
        yield reading(1);
      },
      async function* () {
        throw new Error("502");
      },
      async function* (signal) {
        yield reading(2);
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
      },
      async function* () {
        yield reading(3);
      },
    ],
    3,
  );
  expect(seen).toEqual([1, 2, 3]);
  expect(statuses).toEqual(["live", "lost", "lost", "live", "lost", "live"]);
  expect(opened).toBe(4);
});

test("two GPUs with the same index get their own", () => {
  const gpus = [
    { index: 0, vendor: "nvidia" },
    { index: 0, vendor: "amd" },
  ] as SystemSnapshot["gpus"];
  const own = withOwnGpuIndexes({ ...reading(1), gpus });
  expect(own.gpus.map(({ index, vendor }) => [index, vendor])).toEqual([
    [0, "nvidia"],
    [1, "amd"],
  ]);
  expect(gpus[1]?.index).toBe(0);
});

test("stops at once when it is aborted while it waits for the next attempt", async () => {
  const stop = new AbortController();
  let opened = 0;
  const client = hostClient({
    // Aborts before the wait has begun, like a tab that is hidden in this moment.
    onStatus: (status) => status === "lost" && stop.abort(),
    retryMs: 60_000,
    client: {
      snapshot: async () => reading(0),
      stream: async function* () {
        opened += 1;
        yield reading(opened);
      },
    },
  });
  const seen: number[] = [];
  for await (const { timestamp } of client.stream?.(stop.signal) ?? []) seen.push(timestamp);
  expect(seen).toEqual([1]);
});

test("a single reading gives its GPUs their own indexes, too", async () => {
  const gpus = [{ index: 0 }, { index: 0 }] as SystemSnapshot["gpus"];
  const client = hostClient({
    onStatus: () => {},
    client: { snapshot: async () => ({ ...reading(1), gpus }) },
  });
  expect((await client.snapshot()).gpus.map(({ index }) => index)).toEqual([0, 1]);
});
