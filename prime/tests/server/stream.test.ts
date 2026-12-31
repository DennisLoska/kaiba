import { afterEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SystemSnapshot } from "@pelen/kit/system";
import { createSseParser, type SseFrame } from "../../src/client/lib/stream.ts";
import type { EpicEvent } from "../../src/shared/contracts.ts";
import { loadConfig } from "../../server/config.ts";
import { startServer } from "../../server/main.ts";
import { createPrimeSystemService } from "../../server/system.ts";
import { GOLDEN, readJsonl } from "../fixtures.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "prime-stream-test-"));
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

    const config = loadConfig({
      PRIME_HOST: "127.0.0.1",
      PRIME_PORT: "0",
      PRIME_AGENT_WORLD_DIR: agentWorldDir,
      PRIME_QUOTA_LEDGERS: "",
      PRIME_DIST_DIR: join(root, "dist-empty"),
    });

    const server = startServer({
      config,
      system: createPrimeSystemService({
        baseProbe: { sample: async () => MOCK_SYSTEM },
        drmDir: join(root, "no-drm"),
      }),
      heartbeatMs: 150,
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

      // While disconnected, append events 3 and 4 and ingest them.
      await appendFile(eventsPath, `${JSON.stringify(events[2])}\n${JSON.stringify(events[3])}\n`);
      await server.ingestor.pollOnce();

      // Reconnect with Last-Event-ID set to event 2's SQLite row ID: must replay events 3 and 4.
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
        (frames) => frames.filter((f) => f.event === "epic.event").length >= 2,
      );
      const replayedSeqs = resumed.frames
        .filter((f) => f.event === "epic.event")
        .map((f) => (JSON.parse(f.data) as EpicEvent).seq);
      expect(replayedSeqs).toEqual([3, 4]);

      ac2.abort();
      await reader2.cancel().catch(() => {});
    } finally {
      await server.stop();
    }
  });
});
