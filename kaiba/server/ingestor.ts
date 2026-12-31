import { createHash, randomBytes } from "node:crypto";
import { chmod, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  EPIC_ID_PATTERN,
  type EpicEvent,
  type ExecutiveSummary,
  type Handoff,
  type Hazard,
} from "../src/shared/contracts.ts";
import { fold } from "../src/shared/fold.ts";
import {
  epicEventSchema,
  epicStateSchema,
  executiveSummarySchema,
  handoffSchema,
  hazardSchema,
  parse,
} from "../src/shared/schemas.ts";
import type { IngestCursor, KaibaDb, StoredEventRow } from "./db.ts";
import {
  assetFilePath,
  ensurePrivateDir,
  listDir,
  regularDirStat,
  regularFileStat,
  verifyRegularFileInside,
} from "./fs-util.ts";

interface RegistryEntry {
  readonly epic_id: string;
  readonly dir: string;
}

type ReportError = (context: string, error: unknown) => void;

interface FileVersion {
  readonly ino: number;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface IngestorCallbacks {
  readonly onEpicEvents?: (rows: readonly StoredEventRow[]) => void;
  readonly onEpicChanged?: (epicId: string, lastSeq: number) => void;
  readonly onWorldTick?: () => void | Promise<void>;
  readonly onError?: ReportError;
}

export interface IngestorOptions {
  readonly db: KaibaDb;
  readonly registryDir: string;
  readonly assetsDir: string;
  readonly pollMs?: number;
  readonly callbacks?: IngestorCallbacks;
}

export interface LiveIngestor {
  start(): void;
  stop(): Promise<void>;
  pollOnce(): Promise<void>;
}

const NEWLINE = 0x0a;

function makeCursor(path: string, stat: FileVersion, offset = stat.size): IngestCursor {
  return { path, inode: stat.ino, offset, mtime_ms: Math.trunc(stat.mtimeMs) };
}

/** True if the file was read to its end and did not change since. */
function cursorMatches(cursor: IngestCursor | null, stat: FileVersion): boolean {
  return (
    cursor !== null &&
    cursor.inode === stat.ino &&
    cursor.offset === stat.size &&
    cursor.mtime_ms === Math.trunc(stat.mtimeMs)
  );
}

/** True if the file was replaced or got shorter, so the offset of the cursor means nothing. */
function isRewritten(cursor: IngestCursor | null, stat: FileVersion): boolean {
  return cursor !== null && (cursor.inode !== stat.ino || stat.size < cursor.offset);
}

export function createLiveIngestor(options: IngestorOptions): LiveIngestor {
  const { db, registryDir, assetsDir, pollMs = 1_000, callbacks = {} } = options;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  let stopped = false;

  const reportError: ReportError = (context, error) => {
    if (callbacks.onError) {
      callbacks.onError(context, error);
    } else {
      console.warn(`kaiba ingestor (${context}):`, error instanceof Error ? error.message : error);
    }
  };

  async function runPoll(): Promise<void> {
    const entries = await readRegistryEntries(registryDir, reportError);
    for (const entry of entries) {
      if (stopped) return;
      try {
        await ingestEpic(entry);
      } catch (error) {
        reportError(`epic ${entry.epic_id}`, error);
      }
    }
    if (!stopped && callbacks.onWorldTick) {
      try {
        await callbacks.onWorldTick();
      } catch (error) {
        reportError("world tick", error);
      }
    }
  }

  async function ingestEpic({ epic_id: epicId, dir: sourceDir }: RegistryEntry): Promise<void> {
    // Missing source_dir must NEVER delete historical records from SQLite.
    if (!(await regularDirStat(sourceDir)) || stopped) return;

    const eventsPath = join(sourceDir, "events.jsonl");
    const stat = await regularFileStat(eventsPath);
    if (!stat || stopped) return;

    const cursor = db.getCursor(eventsPath);
    const meta = db.getEpicMeta(epicId);
    const startOffset = cursor?.offset ?? 0;
    const overwritten =
      cursor !== null && stat.size === startOffset && !cursorMatches(cursor, stat);
    const moved = meta !== null && meta.source_dir !== sourceDir;
    if (isRewritten(cursor, stat) || overwritten || moved) {
      return fullReingestEpic(epicId, sourceDir, eventsPath, stat);
    }

    let lastSeq = meta?.last_seq ?? 0;
    const delta = await readCompleteLines(eventsPath, startOffset, stat.size);
    if (stopped) return;
    if (delta !== null && delta.lines.length > 0) {
      // On a non-zero offset, a same-inode rewrite can land mid-line; try full re-ingest.
      const canReingest = startOffset > 0;
      const report = canReingest ? () => {} : reportError;
      const events = parseEventsLines(delta.lines, epicId, lastSeq + 1, report);
      if (events === null) {
        if (canReingest) await fullReingestEpic(epicId, sourceDir, eventsPath, stat);
        return;
      }
      const state = parse(epicStateSchema, fold(events, meta?.state));
      const nextCursor = makeCursor(eventsPath, stat, delta.nextOffset);
      const inserted = db.appendEpicEvents(sourceDir, state, events, nextCursor);
      lastSeq = state.seq;
      if (inserted.length > 0) callbacks.onEpicEvents?.(inserted);
    }

    // Foreign-key child tables require the parent epic row to exist first.
    if (!db.hasEpic(epicId)) return;

    let changed = false;
    for (const ingest of [ingestHazards, ingestHandoffs, ingestSummary]) {
      if (await ingest(epicId, sourceDir)) changed = true;
      if (stopped) return;
    }
    if (changed) callbacks.onEpicChanged?.(epicId, lastSeq);
  }

  async function fullReingestEpic(
    epicId: string,
    sourceDir: string,
    eventsPath: string,
    eventsStat: FileVersion,
  ): Promise<void> {
    const delta = await readCompleteLines(eventsPath, 0, eventsStat.size);
    // Do not wipe existing DB history if stopped or the replaced file has no complete event yet.
    if (stopped || delta === null || delta.lines.length === 0) return;

    const events = parseEventsLines(delta.lines, epicId, 1, reportError);
    if (events === null) return;
    const state = parse(epicStateSchema, fold(events));
    const cursors = [makeCursor(eventsPath, eventsStat, delta.nextOffset)];

    const hazardsPath = join(sourceDir, "hazards.jsonl");
    let hazards: Hazard[] = [];
    const hazardsStat = await regularFileStat(hazardsPath);
    const hazardsDelta =
      hazardsStat && (await readCompleteLines(hazardsPath, 0, hazardsStat.size));
    if (hazardsStat && hazardsDelta) {
      // Unlike the incremental read, this skips the hazards of other epics.
      hazards = parseHazardsLines(hazardsDelta.lines).filter((h) => h.epic_id === epicId);
      cursors.push(makeCursor(hazardsPath, hazardsStat, hazardsDelta.nextOffset));
    }

    const handoffs: Handoff[] = [];
    await readHandoffs(epicId, sourceDir, () => false, (handoff, cursor) => {
      handoffs.push(handoff);
      cursors.push(cursor);
    });

    // If a summary file exists on disk but fails staging (e.g., transient missing asset), preserve
    // the previously stored summary and omit its cursor so the next poll retries automatically.
    const summaryStat = await regularFileStat(summaryFile(sourceDir));
    if (stopped) return;
    const summary = summaryStat && (await stageSummary(epicId, sourceDir));
    if (stopped) return;
    if (summary) cursors.push(summary.cursor);

    db.reingestEpic({
      epicId,
      sourceDir,
      state,
      events,
      hazards,
      handoffs,
      summary,
      preserveExistingSummary: summaryStat !== null && summary === null,
      cursors,
    });
    callbacks.onEpicChanged?.(epicId, state.seq);
  }

  async function ingestHazards(epicId: string, sourceDir: string): Promise<boolean> {
    const hazardsPath = join(sourceDir, "hazards.jsonl");
    const stat = await regularFileStat(hazardsPath);
    if (!stat || stopped) return false;

    const cursor = db.getCursor(hazardsPath);
    const replaceAll = isRewritten(cursor, stat);
    const startOffset = replaceAll ? 0 : (cursor?.offset ?? 0);
    const delta = await readCompleteLines(hazardsPath, startOffset, stat.size);
    if (stopped || delta === null) return false;
    if (!replaceAll && delta.lines.length === 0) return false;

    let hazards: Hazard[];
    try {
      hazards = parseHazardsLines(delta.lines);
    } catch (error) {
      reportError(`hazards.jsonl parse (${epicId})`, error);
      return false;
    }
    const foreign = hazards.find((hazard) => hazard.epic_id !== epicId);
    if (foreign) {
      reportError(`hazards.jsonl epic_id mismatch (${epicId})`, `got ${foreign.epic_id}`);
      return false;
    }

    db.upsertHazards(epicId, hazards, makeCursor(hazardsPath, stat, delta.nextOffset), replaceAll);
    return true;
  }

  async function ingestHandoffs(epicId: string, sourceDir: string): Promise<boolean> {
    let changed = false;
    const isCurrent = (path: string, stat: FileVersion) => cursorMatches(db.getCursor(path), stat);
    await readHandoffs(epicId, sourceDir, isCurrent, (handoff, cursor) => {
      db.upsertHandoff(handoff, cursor);
      changed = true;
    });
    return changed;
  }

  /** Passes each valid handoff to `accept`. A broken one is reported and does not stop the others. */
  async function readHandoffs(
    epicId: string,
    sourceDir: string,
    isCurrent: (path: string, stat: FileVersion) => boolean,
    accept: (handoff: Handoff, cursor: IngestCursor) => void,
  ): Promise<void> {
    const handoffsDir = join(sourceDir, "handoffs");
    for (const fileName of await listJsonFiles(handoffsDir)) {
      const path = join(handoffsDir, fileName);
      const stat = await regularFileStat(path);
      if (stopped) return;
      if (!stat || isCurrent(path, stat)) continue;
      try {
        const handoff = await readValidHandoff(path, fileName, epicId);
        if (stopped) return;
        if (handoff) accept(handoff, makeCursor(path, stat));
      } catch (error) {
        reportError(`handoff ${path}`, error);
      }
    }
  }

  async function ingestSummary(epicId: string, sourceDir: string): Promise<boolean> {
    const summaryPath = summaryFile(sourceDir);
    const stat = await regularFileStat(summaryPath);
    if (!stat || stopped) return false;
    if (
      cursorMatches(db.getCursor(summaryPath), stat) &&
      db.getSummary(epicId) !== null &&
      (await allStoredAssetsPresent(epicId))
    ) {
      return false;
    }

    const staged = await stageSummary(epicId, sourceDir);
    if (!staged || stopped) return false;
    db.upsertSummary(epicId, staged.doc, staged.publishedAt, staged.cursor);
    return true;
  }

  /** Reads the summary and copies its verified assets to `assetsDir`. Null if anything is wrong. */
  async function stageSummary(epicId: string, sourceDir: string) {
    const reject = (context: string, detail: unknown): null => {
      reportError(context, detail);
      return null;
    };
    const summaryPath = summaryFile(sourceDir);
    const stat = await regularFileStat(summaryPath);
    if (!stat) return null;

    let doc: ExecutiveSummary;
    try {
      doc = parse(executiveSummarySchema, JSON.parse(await readFile(summaryPath, "utf8")));
    } catch (error) {
      return reject(`summary ${summaryPath}`, error);
    }
    if (doc.epic_id !== epicId) {
      return reject(`summary epic_id mismatch (${epicId})`, `got ${doc.epic_id}`);
    }

    if (doc.assets.length > 0) {
      const sourceAssetsDir = join(sourceDir, "summary", "assets");
      if (!(await regularDirStat(sourceAssetsDir))) {
        return reject(`summary assets missing (${epicId})`, sourceAssetsDir);
      }
      ensurePrivateDir(assetsDir);

      // The schema has checked every name, so none of them has a path separator.
      for (const { name, bytes: size, sha256 } of doc.assets) {
        const sourcePath = join(sourceAssetsDir, name);
        const verifiedPath = await verifyRegularFileInside(sourcePath, sourceAssetsDir);
        if (!verifiedPath) {
          return reject(`summary asset missing or symlink (${epicId})`, sourcePath);
        }
        const bytes = await readFile(verifiedPath);
        if (bytes.length !== size) {
          return reject(
            `summary asset byte count mismatch (${epicId}/${name})`,
            `expected ${size}, got ${bytes.length}`,
          );
        }
        const digest = createHash("sha256").update(bytes).digest("hex");
        if (digest !== sha256) {
          return reject(
            `summary asset sha256 mismatch (${epicId}/${name})`,
            `expected ${sha256}, got ${digest}`,
          );
        }
        await writeVerifiedAsset(assetFilePath(assetsDir, name, sha256), bytes);
      }
    }

    return {
      doc,
      publishedAt: doc.closed_at ?? new Date(stat.mtimeMs).toISOString(),
      cursor: makeCursor(summaryPath, stat),
    };
  }

  async function allStoredAssetsPresent(epicId: string): Promise<boolean> {
    for (const { name, sha256, bytes } of db.listAssetRecords(epicId)) {
      const stat = await regularFileStat(assetFilePath(assetsDir, name, sha256));
      if (stat?.size !== bytes) return false;
    }
    return true;
  }

  const pollOnce = async (): Promise<void> => {
    if (stopped) return;
    if (inFlight) return inFlight;
    const run = runPoll().finally(() => {
      if (inFlight === run) inFlight = null;
    });
    inFlight = run;
    return run;
  };

  return {
    start() {
      if (timer !== null) return;
      stopped = false;
      void pollOnce();
      timer = setInterval(() => {
        void pollOnce();
      }, pollMs);
    },
    async stop() {
      stopped = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (inFlight) {
        await inFlight.catch(() => {});
      }
    },
    pollOnce,
  };
}

const summaryFile = (sourceDir: string) => join(sourceDir, "summary", "executive-summary.json");

async function listJsonFiles(dirPath: string): Promise<string[]> {
  return (await listDir(dirPath)).filter((name) => name.endsWith(".json"));
}

/** Parses events that must continue at `firstSeq`. Reports the first wrong line and returns null. */
function parseEventsLines(
  lines: readonly string[],
  epicId: string,
  firstSeq: number,
  report: ReportError,
): EpicEvent[] | null {
  const events: EpicEvent[] = [];
  for (const line of lines) {
    let event: EpicEvent;
    try {
      event = parse(epicEventSchema, JSON.parse(line));
    } catch (error) {
      report(`events.jsonl parse (${epicId})`, error);
      return null;
    }
    if (event.epic_id !== epicId) {
      report(`events.jsonl epic_id mismatch (${epicId})`, `got ${event.epic_id}`);
      return null;
    }
    const seq = firstSeq + events.length;
    if (event.seq !== seq) {
      report(`events.jsonl seq gap (${epicId})`, `expected seq ${seq}, got ${event.seq}`);
      return null;
    }
    events.push(event);
  }
  return events;
}

function parseHazardsLines(lines: readonly string[]): Hazard[] {
  return lines.map((line) => parse(hazardSchema, JSON.parse(line)));
}

/** Null for the handoff of another epic or in a file with the wrong name. Throws if it is malformed. */
async function readValidHandoff(
  path: string,
  fileName: string,
  epicId: string,
): Promise<Handoff | null> {
  const handoff = parse(handoffSchema, JSON.parse(await readFile(path, "utf8")));
  return handoff.epic_id === epicId && fileName === `${handoff.issue}.json` ? handoff : null;
}

async function readRegistryEntries(
  registryDir: string,
  reportError: ReportError,
): Promise<RegistryEntry[]> {
  const entries: RegistryEntry[] = [];
  for (const fileName of await listJsonFiles(registryDir)) {
    const filePath = join(registryDir, fileName);
    if (!(await regularFileStat(filePath))) continue;
    try {
      const entry: unknown = JSON.parse(await readFile(filePath, "utf8"));
      if (isRegistryEntry(entry)) entries.push(entry);
    } catch (error) {
      reportError(`registry ${filePath}`, error);
    }
  }
  return entries;
}

function isRegistryEntry(value: unknown): value is RegistryEntry {
  if (typeof value !== "object" || value === null) return false;
  const { v, epic_id, dir, repo, registered_at } = value as Record<string, unknown>;
  return (
    v === 1 &&
    typeof epic_id === "string" &&
    EPIC_ID_PATTERN.test(epic_id) &&
    typeof dir === "string" &&
    isAbsolute(dir) &&
    typeof repo === "string" &&
    typeof registered_at === "string"
  );
}

/**
 * Reads `[offset .. fileSize)` and returns lines up to the final `\n` byte.
 * If no newline appears in the newly read range, returns `null` so a partial trailing line
 * waits for the next poll without advancing the offset.
 */
async function readCompleteLines(
  filePath: string,
  offset: number,
  fileSize: number,
): Promise<{ lines: string[]; nextOffset: number } | null> {
  const byteCount = fileSize - offset;
  if (byteCount <= 0) return { lines: [], nextOffset: offset };

  const handle = await open(filePath, "r");
  try {
    const buffer = Buffer.allocUnsafe(byteCount);
    let totalRead = 0;
    while (totalRead < byteCount) {
      const { bytesRead } = await handle.read(buffer, totalRead, byteCount - totalRead, offset + totalRead);
      if (bytesRead === 0) break;
      totalRead += bytesRead;
    }
    const slice = buffer.subarray(0, totalRead);
    const lastNewline = slice.lastIndexOf(NEWLINE);
    if (lastNewline === -1) return null;

    const completeText = slice.subarray(0, lastNewline).toString("utf8");
    return {
      lines: completeText.split("\n").filter((line) => line.length > 0),
      nextOffset: offset + lastNewline + 1,
    };
  } finally {
    await handle.close();
  }
}

async function writeVerifiedAsset(destPath: string, bytes: Buffer): Promise<void> {
  if ((await regularFileStat(destPath))?.size === bytes.length) return;

  const tmpPath = `${destPath}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    await writeFile(tmpPath, bytes, { mode: 0o600 });
    await chmod(tmpPath, 0o600);
    await rename(tmpPath, destPath);
  } catch (error) {
    await unlink(tmpPath).catch(() => {});
    throw error;
  }
}
