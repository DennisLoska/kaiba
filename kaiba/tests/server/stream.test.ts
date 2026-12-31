import { afterEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SystemSnapshot } from "@pelen/kit/system";
import { createSseParser, type SseFrame } from "../../src/client/lib/stream.ts";
import type { EpicEvent, WorldSnapshot } from "../../src/shared/contracts.ts";
import { loadConfig } from "../../server/config.ts";
import { startServer } from "../../server/main.ts";
import { createKaibaSystemService } from "../../server/system.ts";
import { readWorldSnapshot } from "../../server/world.ts";
import { FIXTURES, GOLDEN, readJson, readJsonl } from "../fixtures.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-stream-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

const MOCK_SYSTEM: SystemSnapshot = {
  timestamp: 1_767_611_700_000,
  platform: "linux",
  uptimeSec: 12_345,
  cpu: { usagePercent: 5, cores: [5], loadAvg: [0.1, 0.1, 0.1] },
  memory: {
    totalBytes: 1024 ** 3,
    usedBytes: 256 * 1024 ** 2,
    freeBytes: 768 * 1024 ** 2,
    cachedBytes: 0,
    swapTotalBytes: 0,
    swapUsedBytes: 0,
  },
  gpus: [],
  disks: [],
};

async function readSseUntil(
  reader: ReadableStreamDefaultReader<string>,
  parser: (chunk: string) => SseFrame[],
  predicate: (frames: SseFrame[], rawText: string) => boolean,
  timeoutMs = 5_000,
): Promise<{ frames: SseFrame[]; rawText: string }> {
  const frames: SseFrame[] = [];
  let rawText = "";
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const remaining = Math.max(10, deadline - Date.now());
    const result = await Promise.race([
      reader.read(),
      new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), remaining)),
    ]);
    if (result === "timeout") {
      throw new Error(`Timed out waiting for SSE frames; got ${frames.length} frames`);
    }
    if (result.done) break;
    rawText += result.value;
    frames.push(...parser(result.value));
    if (predicate(frames, rawText)) return { frames, rawText };
  }
  return { frames, rawText };
}

describe("SSE /api/stream with Last-Event-ID resume and heartbeat", () => {
  test("streams live epic.event with row IDs, resumes via Last-Event-ID, emits heartbeat, and answers HEAD", async () => {
    const root = await makeTempDir();
    const agentWorldDir = join(root, "agent-world");
    const registryDir = join(agentWorldDir, "registry");
    const sourceDir = join(root, "epic-live");
    await mkdir(registryDir, { recursive: true });
    await mkdir(sourceDir, { recursive: true });

    const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    const eventsPath = join(sourceDir, "events.jsonl");
    await writeFile(eventsPath, `${JSON.stringify(events[0])}\n`);
    await writeFile(
      join(registryDir, "example-app-42.json"),
      JSON.stringify({
        v: 1,
        epic_id: "example-app-42",
        dir: sourceDir,
        repo: "example/app",
        registered_at: "2026-01-05T10:00:00.000Z",
      }),
    );

    const baseWorld = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;
    let worldSnapshot: WorldSnapshot = baseWorld;

    const config = loadConfig({
      KAIBA_HOST: "127.0.0.1",
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: agentWorldDir,
      KAIBA_QUOTA_LEDGERS: "",
      KAIBA_DIST_DIR: join(root, "dist-empty"),
    });
    expect(config.quotaLedgerPaths).toEqual([]);

    const server = startServer({
      config,
      system: createKaibaSystemService({
        baseProbe: { sample: async () => MOCK_SYSTEM },
        drmDir: join(root, "no-drm"),
      }),
      getWorld: async () => worldSnapshot,
      heartbeatMs: 150,
      replayBatchSize: 2,
      startIngestor: false,
    });

    try {
      // Initial ingest of event 1 before any client connects.
      await server.ingestor.pollOnce();

      // HEAD must return 200 without hanging.
      const headRes = await fetch(`${server.url}/api/stream`, { method: "HEAD" });
      expect(headRes.status).toBe(200);
      expect(headRes.headers.get("Content-Type")).toContain("text/event-stream");

      const sysHead = await fetch(`${server.url}/api/system/stream`, { method: "HEAD" });
      expect(sysHead.status).toBe(200);

      // Connect client 1 without Last-Event-ID: gets initial world + keepalive + live event 2.
      const ac1 = new AbortController();
      const res1 = await fetch(`${server.url}/api/stream`, { signal: ac1.signal });
      expect(res1.status).toBe(200);
      const reader1 = res1.body!.pipeThrough(new TextDecoderStream()).getReader();
      const parser1 = createSseParser();

      const init1 = await readSseUntil(
        reader1,
        parser1,
        (frames, raw) => frames.some((f) => f.event === "world") && raw.includes(": heartbeat"),
      );
      expect(init1.frames.some((f) => f.event === "world")).toBe(true);
      expect(init1.rawText).toContain(": heartbeat\n\n");

      // Append event 2 and trigger poll: client 1 should receive epic.event with numeric row ID.
      await appendFile(eventsPath, `${JSON.stringify(events[1])}\n`);
      await server.ingestor.pollOnce();

      const live = await readSseUntil(reader1, parser1, (frames) =>
        frames.some((f) => f.event === "epic.event"),
      );
      const event2Frame = live.frames.find((f) => f.event === "epic.event");
      expect(event2Frame?.id).toBeDefined();
      const event2Id = event2Frame!.id!;
      expect((JSON.parse(event2Frame!.data) as EpicEvent).seq).toBe(2);

      // Disconnect client 1.
      ac1.abort();
      await reader1.cancel().catch(() => {});

      // While disconnected, append events 3..7 (5 events > replayBatchSize=2) and update world.
      await appendFile(
        eventsPath,
        events
          .slice(2, 7)
          .map((e) => JSON.stringify(e))
          .join("\n") + "\n",
      );
      await server.ingestor.pollOnce();
      worldSnapshot = { ...baseWorld, postgres: "no-response" };

      // Reconnect with Last-Event-ID set to event 2's SQLite row ID:
      // must paginate and replay all 5 missed events (3..7) AND deliver the fresh world snapshot.
      const ac2 = new AbortController();
      const res2 = await fetch(`${server.url}/api/stream`, {
        headers: { "Last-Event-ID": event2Id },
        signal: ac2.signal,
      });
      expect(res2.status).toBe(200);
      const reader2 = res2.body!.pipeThrough(new TextDecoderStream()).getReader();
      const parser2 = createSseParser();

      const resumed = await readSseUntil(
        reader2,
        parser2,
        (frames) =>
          frames.filter((f) => f.event === "epic.event").length >= 5 &&
          frames.some((f) => f.event === "world"),
      );
      const replayedSeqs = resumed.frames
        .filter((f) => f.event === "epic.event")
        .map((f) => (JSON.parse(f.data) as EpicEvent).seq);
      expect(replayedSeqs).toEqual([3, 4, 5, 6, 7]);

      const worldFrame = resumed.frames.find((f) => f.event === "world");
      expect((JSON.parse(worldFrame!.data) as WorldSnapshot).postgres).toBe("no-response");

      ac2.abort();
      await reader2.cancel().catch(() => {});
    } finally {
      await server.stop();
    }
  });

  test("drops stale initial getWorld() snapshot when a newer broadcast arrives first", async () => {
    const root = await makeTempDir();
    const agentWorldDir = join(root, "agent-world");
    await mkdir(join(agentWorldDir, "registry"), { recursive: true });
    const baseWorld = (await readJson(`${FIXTURES}/world.json`)) as WorldSnapshot;

    let releaseSlowWorld!: () => void;
    let slowWorldStarted!: () => void;
    const slowStarted = new Promise<void>((resolve) => {
      slowWorldStarted = resolve;
    });
    const slowGate = new Promise<void>((resolve) => {
      releaseSlowWorld = resolve;
    });

    const config = loadConfig({
      KAIBA_HOST: "127.0.0.1",
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: agentWorldDir,
      KAIBA_QUOTA_LEDGERS: "",
      KAIBA_DIST_DIR: join(root, "dist-empty"),
    });

    const server = startServer({
      config,
      system: createKaibaSystemService({
        baseProbe: { sample: async () => MOCK_SYSTEM },
        drmDir: join(root, "no-drm"),
      }),
      getWorld: async () => {
        slowWorldStarted();
        await slowGate;
        return { ...baseWorld, postgres: "rejecting" };
      },
      heartbeatMs: 100,
      startIngestor: false,
    });

    try {
      const ac = new AbortController();
      const res = await fetch(`${server.url}/api/stream`, { signal: ac.signal });
      expect(res.status).toBe(200);
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      const parser = createSseParser();

      await slowStarted;
      // Publish newer world while initial getWorld() is still in flight.
      server.streamHub.publishWorld({ ...baseWorld, postgres: "accepting" });
      releaseSlowWorld();

      // Wait for at least one heartbeat after the broadcast so any stale frame would have arrived.
      const collected = await readSseUntil(
        reader,
        parser,
        (frames, raw) => frames.some((f) => f.event === "world") && raw.includes(": heartbeat"),
      );
      const worldStates = collected.frames
        .filter((f) => f.event === "world")
        .map((f) => (JSON.parse(f.data) as WorldSnapshot).postgres);
      expect(worldStates).toEqual(["accepting"]);

      ac.abort();
      await reader.cancel().catch(() => {});
    } finally {
      await server.stop();
    }
  });

  test("a busy Codex session does not broadcast the world on every poll", async () => {
    const root = await makeTempDir();
    const agentWorldDir = join(root, "agent-world");
    await mkdir(join(agentWorldDir, "registry"), { recursive: true });
    const codexHome = join(root, ".codex");
    const sessionDir = join(codexHome, "sessions", "2026", "12", "31");
    await mkdir(sessionDir, { recursive: true });
    await writeFile(
      join(codexHome, "PROVIDERS.md"),
      "## Quota pools\n| codex | codex | * | 5h | - | - |\n",
    );
    let now = Date.parse("2026-12-31T18:00:00.000Z");
    const writeUsage = (usedPercent: number) =>
      writeFile(
        join(sessionDir, "rollout-1.jsonl"),
        JSON.stringify({
          timestamp: new Date(now).toISOString(),
          type: "event_msg",
          payload: {
            type: "token_count",
            rate_limits: {
              primary: {
                used_percent: usedPercent,
                window_minutes: 300,
                resets_at: Date.parse("2026-12-31T20:00:00.000Z") / 1000,
              },
            },
          },
        }),
      );

    const config = loadConfig({
      HOME: root,
      KAIBA_PORT: "0",
      KAIBA_AGENT_WORLD_DIR: agentWorldDir,
      KAIBA_DIST_DIR: join(root, "dist-empty"),
      KAIBA_PROC_DIR: join(root, "no-proc"),
      KAIBA_DRM_DIR: join(root, "no-drm"),
    });
    const server = startServer({
      config,
      system: createKaibaSystemService({
        baseProbe: { sample: async () => MOCK_SYSTEM },
        drmDir: config.drmDir,
      }),
      getWorld: () =>
        readWorldSnapshot({
          ...config,
          now: () => now,
          checkPostgres: async () => "unknown",
          readTmpUsage: async () => null,
        }),
      heartbeatMs: 100,
      startIngestor: false,
    });

    try {
      await writeUsage(10);
      const ac = new AbortController();
      const res = await fetch(`${server.url}/api/stream`, { signal: ac.signal });
      const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
      const parser = createSseParser();
      const usedPercents = (frames: readonly { event?: string; data: string }[]) =>
        frames
          .filter((frame) => frame.event === "world")
          .map(({ data }) => (JSON.parse(data) as WorldSnapshot).quota[0]?.usage?.[0]?.used_percent);

      const first = await readSseUntil(reader, parser, (frames) =>
        frames.some((frame) => frame.event === "world"),
      );
      expect(usedPercents(first.frames)).toEqual([10]);

      // 59 polls, one per second, while Codex uses more with each of them.
      for (let poll = 1; poll < 60; poll += 1) {
        now += 1_000;
        await writeUsage(10 + poll);
        await server.ingestor.pollOnce();
      }
      now += 1_000;
      await server.ingestor.pollOnce();
      const rest = await readSseUntil(reader, parser, (frames) =>
        frames.some((frame) => frame.event === "world"),
      );
      expect(usedPercents(rest.frames)).toEqual([69]);

      ac.abort();
      await reader.cancel().catch(() => {});
    } finally {
      await server.stop();
    }
  });
});
