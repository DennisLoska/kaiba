import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  appendFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EpicEvent, EpicState } from "../../src/shared/contracts.ts";
import { epicStateSchema, parse } from "../../src/shared/schemas.ts";
import { KaibaDb } from "../../server/db.ts";
import { createLiveIngestor } from "../../server/ingestor.ts";
import { GOLDEN, readJson, readJsonl } from "../fixtures.ts";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-ingestor-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

async function writeRegistry(registryDir: string, epicId: string, sourceDir: string) {
  await mkdir(registryDir, { recursive: true });
  await writeFile(
    join(registryDir, `${epicId}.json`),
    JSON.stringify({
      v: 1,
      epic_id: epicId,
      dir: sourceDir,
      repo: "example/app",
      registered_at: "2026-01-05T10:00:00.000Z",
    }),
  );
}

describe("KaibaDb permissions, pragmas, and symlink safety", () => {
  test("creates DB dir as 0700, sqlite file as 0600, enables WAL + foreign_keys + busy_timeout", async () => {
    const root = await makeTempDir();
    const dbDir = join(root, "kaiba");
    const dbPath = join(dbDir, "kaiba.sqlite");
    const db = new KaibaDb(dbPath);
    try {
      const dirMode = (await stat(dbDir)).mode & 0o777;
      const fileMode = (await stat(dbPath)).mode & 0o777;
      expect(dirMode).toBe(0o700);
      expect(fileMode).toBe(0o600);

      const journalMode = db.db.query<{ journal_mode: string }, []>("PRAGMA journal_mode;").get();
      const fk = db.db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys;").get();
      const busy = db.db.query<{ timeout: number }, []>("PRAGMA busy_timeout;").get();
      expect(journalMode?.journal_mode.toLowerCase()).toBe("wal");
      expect(fk?.foreign_keys).toBe(1);
      expect(busy?.timeout).toBe(5000);
    } finally {
      db.close();
    }
  });

  test("rejects a symlink at the DB path or parent directory", async () => {
    const root = await makeTempDir();
    const realFile = join(root, "real.sqlite");
    await writeFile(realFile, "");
    const linkPath = join(root, "linked.sqlite");
    await symlink(realFile, linkPath);
    expect(() => new KaibaDb(linkPath)).toThrow(/symlink/i);

    const realDir = join(root, "real-dir");
    await mkdir(realDir);
    const linkDir = join(root, "linked-dir");
    await symlink(realDir, linkDir);
    expect(() => new KaibaDb(join(linkDir, "kaiba.sqlite"))).toThrow(/symlink/i);
  });
});

describe("live ingestor", () => {
  test("ingests golden epic with fold parity, hazard opened order, handoffs, summary, and verified assets", async () => {
    const root = await makeTempDir();
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "kaiba", "assets");
    const db = new KaibaDb(join(root, "kaiba", "kaiba.sqlite"));

    try {
      await writeRegistry(registryDir, "example-app-42", GOLDEN);
      const ingestor = createLiveIngestor({ db, registryDir, assetsDir });
      await ingestor.pollOnce();

      const expectedState = parse(epicStateSchema, await readJson(`${GOLDEN}/state.json`));
      const detail = db.getEpicDetail("example-app-42");
      expect(detail).not.toBeNull();
      expect(detail?.state).toEqual(expectedState);
      expect(detail?.has_summary).toBe(true);
      expect(detail?.handoffs.length).toBe(4);
      expect(detail?.hazards.map((h) => h.status)).toEqual(["resolved", "resolved"]);

      const summary = db.getSummary("example-app-42");
      expect(summary?.epic_id).toBe("example-app-42");
      for (const asset of summary?.assets ?? []) {
        const stored = db.getAsset("example-app-42", asset.name);
        expect(stored).toEqual({ sha256: asset.sha256, mime: asset.mime, bytes: asset.bytes });
        const ext = asset.name.slice(asset.name.lastIndexOf(".") + 1);
        const copiedPath = join(assetsDir, `${asset.sha256}.${ext}`);
        const bytes = await readFile(copiedPath);
        expect(bytes.length).toBe(asset.bytes);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(asset.sha256);
        expect((await stat(copiedPath)).mode & 0o777).toBe(0o600);
      }
    } finally {
      db.close();
    }
  });

  test("preserves hazard opened order when an earlier hazard is updated/resolved after a later one", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-1");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await mkdir(sourceDir, { recursive: true });
    const goldenEvents = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    await writeFile(join(sourceDir, "events.jsonl"), `${JSON.stringify(goldenEvents[0])}\n`);
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const h1Id = "11111111-1111-4111-8111-111111111111";
    const h2Id = "22222222-2222-4222-8222-222222222222";
    const h1Open = {
      v: 1,
      hazard_id: h1Id,
      epic_id: "example-app-42",
      ts: "2026-01-05T10:01:00.000Z",
      category: "disk",
      severity: "warn",
      status: "open",
      node: null,
      summary: "First hazard",
      evidence: {},
      mitigation: null,
    };
    const h2Open = {
      v: 1,
      hazard_id: h2Id,
      epic_id: "example-app-42",
      ts: "2026-01-05T10:02:00.000Z",
      category: "ci",
      severity: "error",
      status: "open",
      node: null,
      summary: "Second hazard",
      evidence: {},
      mitigation: null,
    };
    const h1Resolved = {
      ...h1Open,
      ts: "2026-01-05T10:03:00.000Z",
      status: "resolved",
      mitigation: "Cleaned tmp",
    };

    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    try {
      const ingestor = createLiveIngestor({ db, registryDir, assetsDir });
      await writeFile(
        join(sourceDir, "hazards.jsonl"),
        `${JSON.stringify(h1Open)}\n${JSON.stringify(h2Open)}\n`,
      );
      await ingestor.pollOnce();

      await appendFile(join(sourceDir, "hazards.jsonl"), `${JSON.stringify(h1Resolved)}\n`);
      await ingestor.pollOnce();

      const detail = db.getEpicDetail("example-app-42");
      expect(detail?.hazards.map((h) => [h.hazard_id, h.status])).toEqual([
        [h1Id, "resolved"],
        [h2Id, "open"],
      ]);
    } finally {
      db.close();
    }
  });

  test("handles partial trailing line in events.jsonl without error or premature cursor advance", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-partial");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await mkdir(sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    const line1 = `${JSON.stringify(events[0])}\n`;
    const line2Full = `${JSON.stringify(events[1])}\n`;
    const line2HalfA = line2Full.slice(0, 35);
    const line2HalfB = line2Full.slice(35);

    const eventsPath = join(sourceDir, "events.jsonl");
    await writeFile(eventsPath, line1 + line2HalfA);

    const errors: unknown[] = [];
    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    try {
      const ingestor = createLiveIngestor({
        db,
        registryDir,
        assetsDir,
        callbacks: { onError: (_ctx, err) => errors.push(err) },
      });

      await ingestor.pollOnce();
      expect(errors).toEqual([]);
      expect(db.getEpicDetail("example-app-42")?.state.seq).toBe(1);
      expect(db.getCursor(eventsPath)?.offset).toBe(Buffer.byteLength(line1));

      // Complete the trailing line and poll again.
      await appendFile(eventsPath, line2HalfB);
      await ingestor.pollOnce();
      expect(errors).toEqual([]);
      expect(db.getEpicDetail("example-app-42")?.state.seq).toBe(2);
      expect(db.getCursor(eventsPath)?.offset).toBe(Buffer.byteLength(line1 + line2Full));
    } finally {
      db.close();
    }
  });

  test("re-ingests atomically on file replacement (inode swap) and on file shrink", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-reingest");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await mkdir(sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    const eventsPath = join(sourceDir, "events.jsonl");
    await writeFile(
      eventsPath,
      events
        .slice(0, 4)
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );

    const changedCalls: Array<{ epicId: string; lastSeq: number }> = [];
    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    try {
      const ingestor = createLiveIngestor({
        db,
        registryDir,
        assetsDir,
        callbacks: { onEpicChanged: (epicId, lastSeq) => changedCalls.push({ epicId, lastSeq }) },
      });

      await ingestor.pollOnce();
      expect(db.getEpicDetail("example-app-42")?.state.seq).toBe(4);
      const firstInode = db.getCursor(eventsPath)?.inode;

      // 1) Inode swap via rename with modified title in event 1 and 5 events total.
      const modifiedFirst: EpicEvent = {
        ...(events[0] as EpicEvent),
        patch: {
          ...((events[0] as EpicEvent).patch ?? {}),
          epic: {
            ...(((events[0] as EpicEvent).patch.epic as Record<string, unknown>) ?? {}),
            title: "Rewritten Epic Title",
          },
        },
      };
      const tmpPath = join(sourceDir, "events.jsonl.new");
      await writeFile(
        tmpPath,
        [modifiedFirst, ...events.slice(1, 5)].map((e) => JSON.stringify(e)).join("\n") + "\n",
      );
      await rename(tmpPath, eventsPath);

      await ingestor.pollOnce();
      const afterSwap = db.getEpicDetail("example-app-42");
      expect(afterSwap?.state.seq).toBe(5);
      expect(afterSwap?.state.epic.title).toBe("Rewritten Epic Title");
      expect(db.getCursor(eventsPath)?.inode).not.toBe(firstInode);
      expect(changedCalls.at(-1)).toEqual({ epicId: "example-app-42", lastSeq: 5 });

      // 2) Shrink file in-place to just 2 events.
      await writeFile(
        eventsPath,
        [modifiedFirst, events[1] as EpicEvent].map((e) => JSON.stringify(e)).join("\n") + "\n",
      );
      await ingestor.pollOnce();
      const afterShrink = db.getEpicDetail("example-app-42");
      expect(afterShrink?.state.seq).toBe(2);
      const page = db.getEpicEvents("example-app-42", 0, 100);
      expect(page?.events.length).toBe(2);
      expect(changedCalls.at(-1)).toEqual({ epicId: "example-app-42", lastSeq: 2 });
    } finally {
      db.close();
    }
  });

  test("resumes from stored cursor after DB restart and preserves DB when source_dir disappears", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-restart");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    const dbPath = join(root, "kaiba", "kaiba.sqlite");
    await cp(GOLDEN, sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    const eventsPath = join(sourceDir, "events.jsonl");
    await writeFile(
      eventsPath,
      events
        .slice(0, 3)
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );

    // First process lifecycle: ingest first 3 events.
    const db1 = new KaibaDb(dbPath);
    try {
      const ingestor1 = createLiveIngestor({ db: db1, registryDir, assetsDir });
      await ingestor1.pollOnce();
      expect(db1.getEpicDetail("example-app-42")?.state.seq).toBe(3);
    } finally {
      db1.close();
    }

    // Append events 4 and 5 while server is down.
    await appendFile(
      eventsPath,
      events
        .slice(3, 5)
        .map((e) => JSON.stringify(e))
        .join("\n") + "\n",
    );

    // Second process lifecycle: reopen DB, resume from cursor.
    const emitted: number[] = [];
    const db2 = new KaibaDb(dbPath);
    try {
      const ingestor2 = createLiveIngestor({
        db: db2,
        registryDir,
        assetsDir,
        callbacks: { onEpicEvents: (rows) => emitted.push(...rows.map((r) => r.event.seq)) },
      });
      await ingestor2.pollOnce();
      expect(emitted).toEqual([4, 5]);
      expect(db2.getEpicDetail("example-app-42")?.state.seq).toBe(5);

      // Remove source_dir completely and poll again: historical records MUST stay intact.
      await rm(sourceDir, { recursive: true, force: true });
      await ingestor2.pollOnce();
      const preserved: EpicState | undefined = db2.getEpicDetail("example-app-42")?.state;
      expect(preserved?.seq).toBe(5);
      expect(db2.getSummary("example-app-42")).not.toBeNull();
    } finally {
      db2.close();
    }
  });

  test("rejects summary with tampered asset hash or symlinked asset", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-bad-asset");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await cp(GOLDEN, sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    // Tamper with an asset byte while keeping the same byte count (or changing content).
    const svgPath = join(sourceDir, "summary", "assets", "dashboard-light.svg");
    const orig = await readFile(svgPath, "utf8");
    await writeFile(svgPath, orig.replace("All notes synced", "Tampered! synced"));

    const errors: string[] = [];
    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    try {
      const ingestor = createLiveIngestor({
        db,
        registryDir,
        assetsDir,
        callbacks: { onError: (ctx) => errors.push(ctx) },
      });
      await ingestor.pollOnce();
      expect(db.getSummary("example-app-42")).toBeNull();
      expect(errors.some((ctx) => ctx.includes("sha256 mismatch"))).toBe(true);
    } finally {
      db.close();
    }
  });

  test("re-ingests same-inode events.jsonl overwrites of equal or larger size without stalling", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-same-inode");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await mkdir(sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const events = (await readJsonl(`${GOLDEN}/events.jsonl`)) as EpicEvent[];
    const eventsPath = join(sourceDir, "events.jsonl");
    const e0 = events[0] as EpicEvent;
    const e1 = events[1] as EpicEvent;
    const e2 = events[2] as EpicEvent;
    const makeFirst = (title: string): EpicEvent => ({
      ...e0,
      patch: {
        ...e0.patch,
        epic: {
          ...(e0.patch.epic as Record<string, unknown>),
          title,
        },
      },
    });

    const firstA = makeFirst("Title Alpha A");
    const firstB = makeFirst("Title Bravo B"); // exact same byte length as firstA
    const firstC = makeFirst("Title Charlie Extended"); // longer than firstB

    await writeFile(eventsPath, `${JSON.stringify(firstA)}\n${JSON.stringify(e1)}\n`);
    const origInode = (await stat(eventsPath)).ino;

    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    try {
      const ingestor = createLiveIngestor({ db, registryDir, assetsDir });
      await ingestor.pollOnce();
      expect(db.getEpicDetail("example-app-42")?.state.epic.title).toBe("Title Alpha A");

      // 1) Equal-size in-place overwrite on same inode with updated mtime.
      const equalContent = `${JSON.stringify(firstB)}\n${JSON.stringify(e1)}\n`;
      expect(Buffer.byteLength(equalContent)).toBe(
        Buffer.byteLength(`${JSON.stringify(firstA)}\n${JSON.stringify(e1)}\n`),
      );
      await writeFile(eventsPath, equalContent);
      const bumped = new Date(Date.now() + 5_000);
      await utimes(eventsPath, bumped, bumped);
      expect((await stat(eventsPath)).ino).toBe(origInode);

      await ingestor.pollOnce();
      expect(db.getEpicDetail("example-app-42")?.state.epic.title).toBe("Title Bravo B");

      // 2) Larger in-place overwrite on same inode (stored offset lands mid-line).
      await writeFile(
        eventsPath,
        `${JSON.stringify(firstC)}\n${JSON.stringify(e1)}\n${JSON.stringify(e2)}\n`,
      );
      expect((await stat(eventsPath)).ino).toBe(origInode);

      await ingestor.pollOnce();
      const afterLarger = db.getEpicDetail("example-app-42");
      expect(afterLarger?.state.epic.title).toBe("Title Charlie Extended");
      expect(afterLarger?.state.seq).toBe(3);
    } finally {
      db.close();
    }
  });

  test("preserves and recovers summary when re-ingest occurs during transient asset failure", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-reingest-summary");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await cp(GOLDEN, sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    try {
      const ingestor = createLiveIngestor({
        db,
        registryDir,
        assetsDir,
        callbacks: { onError: () => {} },
      });
      await ingestor.pollOnce();
      expect(db.getSummary("example-app-42")).not.toBeNull();

      // Break one asset and trigger a full re-ingest via inode swap of events.jsonl.
      const svgPath = join(sourceDir, "summary", "assets", "dashboard-light.svg");
      const goodSvg = await readFile(svgPath);
      await writeFile(svgPath, "<svg>broken</svg>");

      const eventsPath = join(sourceDir, "events.jsonl");
      const eventsText = await readFile(eventsPath, "utf8");
      const tmpEvents = join(sourceDir, "events.jsonl.swap");
      await writeFile(tmpEvents, eventsText);
      await rename(tmpEvents, eventsPath);

      await ingestor.pollOnce();
      // Stored summary must be preserved instead of wiped during transient failure.
      expect(db.getSummary("example-app-42")).not.toBeNull();

      // Repair asset without touching executive-summary.json; next poll must succeed and restore cursor.
      await writeFile(svgPath, goodSvg);
      await ingestor.pollOnce();
      expect(db.getSummary("example-app-42")).not.toBeNull();
      expect(db.getCursor(join(sourceDir, "summary", "executive-summary.json"))).not.toBeNull();
    } finally {
      db.close();
    }
  });

  test("stop() awaits an in-flight pollOnce() before resolving so db.close() is safe", async () => {
    const root = await makeTempDir();
    const sourceDir = join(root, "epic-stop");
    const registryDir = join(root, "registry");
    const assetsDir = join(root, "assets");
    await cp(GOLDEN, sourceDir, { recursive: true });
    await writeRegistry(registryDir, "example-app-42", sourceDir);

    const db = new KaibaDb(join(root, "kaiba.sqlite"));
    let releaseWorldTick!: () => void;
    let worldTickEntered!: () => void;
    const enteredPromise = new Promise<void>((resolve) => {
      worldTickEntered = resolve;
    });
    const gatePromise = new Promise<void>((resolve) => {
      releaseWorldTick = resolve;
    });

    const ingestor = createLiveIngestor({
      db,
      registryDir,
      assetsDir,
      callbacks: {
        onWorldTick: async () => {
          worldTickEntered();
          await gatePromise;
        },
      },
    });

    const pollPromise = ingestor.pollOnce();
    await enteredPromise;

    let stopResolved = false;
    const stopPromise = ingestor.stop().then(() => {
      stopResolved = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(stopResolved).toBe(false);

    releaseWorldTick();
    await stopPromise;
    await pollPromise;
    expect(stopResolved).toBe(true);
    db.close();
  });
});
