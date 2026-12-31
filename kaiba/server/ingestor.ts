import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  unlink,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, sep } from "node:path";
import {
  ASSET_NAME_PATTERN,
  EPIC_ID_PATTERN,
  type EpicEvent,
  type EpicState,
  type ExecutiveSummary,
  type Handoff,
  type Hazard,
} from "../src/shared/contracts.ts";
import { applyEvent, fold } from "../src/shared/fold.ts";
import {
  epicEventSchema,
  epicStateSchema,
  executiveSummarySchema,
  handoffSchema,
  hazardSchema,
  parse,
} from "../src/shared/schemas.ts";
import type { IngestCursor, KaibaDb, StoredEventRow } from "./db.ts";

interface RegistryEntry {
  readonly v: 1;
  readonly epic_id: string;
  readonly dir: string;
  readonly repo: string;
  readonly registered_at: string;
}

export interface IngestorCallbacks {
  readonly onEpicEvents?: (rows: readonly StoredEventRow[]) => void;
  readonly onEpicChanged?: (epicId: string, lastSeq: number) => void;
  readonly onWorldTick?: () => void | Promise<void>;
  readonly onError?: (context: string, error: unknown) => void;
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

export function createLiveIngestor(options: IngestorOptions): LiveIngestor {
  const { db, registryDir, assetsDir, pollMs = 1_000, callbacks = {} } = options;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  let stopped = false;

  const reportError = (context: string, error: unknown) => {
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

  async function ingestEpic(entry: RegistryEntry): Promise<void> {
    if (stopped) return;
    const { epic_id: epicId, dir: sourceDir } = entry;
    // Missing source_dir must NEVER delete historical records from SQLite.
    const dirStat = await safeRegularDirStat(sourceDir);
    if (!dirStat || stopped) return;

    const eventsPath = join(sourceDir, "events.jsonl");
    const eventsStat = await safeRegularFileStat(eventsPath);
    if (!eventsStat || stopped) return;

    const cursor = db.getCursor(eventsPath);
    const meta = db.getEpicMeta(epicId);
    const mtimeMs = Math.trunc(eventsStat.mtimeMs);
    const inodeChanged = cursor !== null && eventsStat.ino !== cursor.inode;
    const fileShrunk = cursor !== null && eventsStat.size < cursor.offset;
    const sameSizeModified =
      cursor !== null && eventsStat.size === cursor.offset && mtimeMs !== cursor.mtime_ms;
    const sourceDirChanged = meta !== null && meta.source_dir !== sourceDir;

    if (inodeChanged || fileShrunk || sameSizeModified || sourceDirChanged) {
      await fullReingestEpic(epicId, sourceDir, eventsPath, eventsStat);
      return;
    }

    let currentLastSeq = meta?.last_seq ?? 0;

    // Incremental read of events.jsonl from stored offset up to the last complete newline.
    const startOffset = cursor?.offset ?? 0;
    if (eventsStat.size > startOffset) {
      const delta = await readCompleteLinesFromOffset(eventsPath, startOffset, eventsStat.size);
      if (stopped) return;
      if (delta !== null && delta.lines.length > 0) {
        const parsedEvents: EpicEvent[] = [];
        let shouldReingest = false;
        let expectedSeq = currentLastSeq + 1;
        let nextState: EpicState | undefined = meta?.state;

        for (const line of delta.lines) {
          let event: EpicEvent;
          try {
            event = parse(epicEventSchema, JSON.parse(line));
          } catch (error) {
            // On a non-zero offset, a same-inode rewrite can land mid-line; try full re-ingest.
            if (startOffset > 0) {
              shouldReingest = true;
              break;
            }
            reportError(`events.jsonl parse (${epicId})`, error);
            return;
          }
          if (event.epic_id !== epicId) {
            if (startOffset > 0) {
              shouldReingest = true;
              break;
            }
            reportError(`events.jsonl epic_id mismatch (${epicId})`, `got ${event.epic_id}`);
            return;
          }
          if (event.seq !== expectedSeq) {
            if (startOffset > 0) {
              shouldReingest = true;
              break;
            }
            reportError(
              `events.jsonl seq gap (${epicId})`,
              `expected seq ${expectedSeq}, got ${event.seq}`,
            );
            return;
          }
          nextState = applyEvent(nextState, event);
          parsedEvents.push(event);
          expectedSeq += 1;
        }

        if (shouldReingest) {
          await fullReingestEpic(epicId, sourceDir, eventsPath, eventsStat);
          return;
        }

        if (parsedEvents.length > 0 && nextState) {
          const validatedState = parse(epicStateSchema, nextState);
          const nextCursor: IngestCursor = {
            path: eventsPath,
            inode: eventsStat.ino,
            offset: delta.nextOffset,
            mtime_ms: mtimeMs,
          };
          if (stopped) return;
          const inserted = db.appendEpicEvents(sourceDir, validatedState, parsedEvents, nextCursor);
          currentLastSeq = validatedState.seq;
          if (inserted.length > 0 && !stopped) callbacks.onEpicEvents?.(inserted);
        }
      }
    }

    if (stopped) return;
    // Foreign-key child tables require the parent epic row to exist first.
    if (!db.hasEpic(epicId)) return;

    let changed = false;
    if (await ingestHazardsIncremental(epicId, sourceDir)) changed = true;
    if (stopped) return;
    if (await ingestHandoffsIncremental(epicId, sourceDir)) changed = true;
    if (stopped) return;
    if (await ingestSummaryIncremental(epicId, sourceDir)) changed = true;
    if (stopped) return;

    if (changed) {
      callbacks.onEpicChanged?.(epicId, currentLastSeq);
    }
  }

  async function fullReingestEpic(
    epicId: string,
    sourceDir: string,
    eventsPath: string,
    eventsStat: { ino: number; size: number; mtimeMs: number },
  ): Promise<void> {
    const delta = await readCompleteLinesFromOffset(eventsPath, 0, eventsStat.size);
    // Do not wipe existing DB history if stopped or the replaced file has no complete event yet.
    if (stopped || delta === null || delta.lines.length === 0) return;

    const events: EpicEvent[] = [];
    let expectedSeq = 1;
    for (const line of delta.lines) {
      const event = parse(epicEventSchema, JSON.parse(line));
      if (event.epic_id !== epicId) {
        throw new Error(`events.jsonl epic_id mismatch: expected ${epicId}, got ${event.epic_id}`);
      }
      if (event.seq !== expectedSeq) {
        throw new Error(`events.jsonl seq mismatch: expected ${expectedSeq}, got ${event.seq}`);
      }
      events.push(event);
      expectedSeq += 1;
    }

    const folded = fold(events);
    if (!folded) return;
    const state = parse(epicStateSchema, folded);

    const cursors: IngestCursor[] = [
      {
        path: eventsPath,
        inode: eventsStat.ino,
        offset: delta.nextOffset,
        mtime_ms: Math.trunc(eventsStat.mtimeMs),
      },
    ];

    // Read hazards.jsonl from offset 0.
    const hazardsPath = join(sourceDir, "hazards.jsonl");
    const hazards: Hazard[] = [];
    const hazardsStat = await safeRegularFileStat(hazardsPath);
    if (hazardsStat) {
      const hDelta = await readCompleteLinesFromOffset(hazardsPath, 0, hazardsStat.size);
      if (hDelta) {
        for (const line of hDelta.lines) {
          const hazard = parse(hazardSchema, JSON.parse(line));
          if (hazard.epic_id === epicId) hazards.push(hazard);
        }
        cursors.push({
          path: hazardsPath,
          inode: hazardsStat.ino,
          offset: hDelta.nextOffset,
          mtime_ms: Math.trunc(hazardsStat.mtimeMs),
        });
      }
    }

    // Read all valid handoffs.
    const handoffsDir = join(sourceDir, "handoffs");
    const handoffs: Handoff[] = [];
    for (const fileName of await safeListJsonFiles(handoffsDir)) {
      const handoffPath = join(handoffsDir, fileName);
      const hStat = await safeRegularFileStat(handoffPath);
      if (!hStat) continue;
      try {
        const handoff = parse(handoffSchema, JSON.parse(await readFile(handoffPath, "utf8")));
        if (handoff.epic_id !== epicId || fileName !== `${handoff.issue}.json`) continue;
        handoffs.push(handoff);
        cursors.push({
          path: handoffPath,
          inode: hStat.ino,
          offset: hStat.size,
          mtime_ms: Math.trunc(hStat.mtimeMs),
        });
      } catch (error) {
        reportError(`handoff ${handoffPath}`, error);
      }
    }

    // Read & verify summary + assets if present. If a summary file exists on disk but fails
    // staging (e.g., transient missing asset), preserve the previously stored summary and omit
    // the summary cursor so the next poll retries automatically.
    const summaryPath = join(sourceDir, "summary", "executive-summary.json");
    const summaryFileExists = (await safeRegularFileStat(summaryPath)) !== null;
    if (stopped) return;
    const summaryResult = summaryFileExists
      ? await loadAndStageSummary(epicId, sourceDir, assetsDir, reportError)
      : null;
    if (stopped) return;
    if (summaryResult) {
      cursors.push(summaryResult.cursor);
    }

    db.reingestEpic({
      epicId,
      sourceDir,
      state,
      events,
      hazards,
      handoffs,
      summary: summaryResult
        ? { doc: summaryResult.summary, publishedAt: summaryResult.publishedAt }
        : null,
      preserveExistingSummary: summaryFileExists && summaryResult === null,
      cursors,
    });

    if (!stopped) callbacks.onEpicChanged?.(epicId, state.seq);
  }

  async function ingestHazardsIncremental(epicId: string, sourceDir: string): Promise<boolean> {
    const hazardsPath = join(sourceDir, "hazards.jsonl");
    const stat = await safeRegularFileStat(hazardsPath);
    if (!stat || stopped) return false;

    const cursor = db.getCursor(hazardsPath);
    const replaceAll = cursor !== null && (stat.ino !== cursor.inode || stat.size < cursor.offset);
    const startOffset = replaceAll ? 0 : (cursor?.offset ?? 0);

    if (!replaceAll && stat.size <= startOffset) return false;

    const delta = await readCompleteLinesFromOffset(hazardsPath, startOffset, stat.size);
    if (stopped || delta === null) return false;
    if (!replaceAll && delta.lines.length === 0) return false;

    const hazards: Hazard[] = [];
    for (const line of delta.lines) {
      try {
        const hazard = parse(hazardSchema, JSON.parse(line));
        if (hazard.epic_id !== epicId) {
          reportError(`hazards.jsonl epic_id mismatch (${epicId})`, `got ${hazard.epic_id}`);
          return false;
        }
        hazards.push(hazard);
      } catch (error) {
        reportError(`hazards.jsonl parse (${epicId})`, error);
        return false;
      }
    }

    const nextCursor: IngestCursor = {
      path: hazardsPath,
      inode: stat.ino,
      offset: delta.nextOffset,
      mtime_ms: Math.trunc(stat.mtimeMs),
    };
    if (stopped) return false;
    db.upsertHazards(epicId, hazards, nextCursor, replaceAll);
    return hazards.length > 0 || replaceAll;
  }

  async function ingestHandoffsIncremental(epicId: string, sourceDir: string): Promise<boolean> {
    const handoffsDir = join(sourceDir, "handoffs");
    const files = await safeListJsonFiles(handoffsDir);
    let changed = false;

    for (const fileName of files) {
      if (stopped) return changed;
      const handoffPath = join(handoffsDir, fileName);
      const stat = await safeRegularFileStat(handoffPath);
      if (!stat || stopped) continue;

      const mtimeMs = Math.trunc(stat.mtimeMs);
      const cursor = db.getCursor(handoffPath);
      if (
        cursor !== null &&
        cursor.inode === stat.ino &&
        cursor.offset === stat.size &&
        cursor.mtime_ms === mtimeMs
      ) {
        continue;
      }

      try {
        const handoff = parse(handoffSchema, JSON.parse(await readFile(handoffPath, "utf8")));
        if (stopped) return changed;
        if (handoff.epic_id !== epicId || fileName !== `${handoff.issue}.json`) continue;
        db.upsertHandoff(handoff, {
          path: handoffPath,
          inode: stat.ino,
          offset: stat.size,
          mtime_ms: mtimeMs,
        });
        changed = true;
      } catch (error) {
        reportError(`handoff ${handoffPath}`, error);
      }
    }

    return changed;
  }

  async function ingestSummaryIncremental(epicId: string, sourceDir: string): Promise<boolean> {
    const summaryPath = join(sourceDir, "summary", "executive-summary.json");
    const stat = await safeRegularFileStat(summaryPath);
    if (!stat || stopped) return false;

    const mtimeMs = Math.trunc(stat.mtimeMs);
    const cursor = db.getCursor(summaryPath);
    if (
      cursor !== null &&
      cursor.inode === stat.ino &&
      cursor.offset === stat.size &&
      cursor.mtime_ms === mtimeMs &&
      db.getSummary(epicId) !== null &&
      (await allStoredAssetsPresent(db, epicId, assetsDir))
    ) {
      return false;
    }

    const result = await loadAndStageSummary(epicId, sourceDir, assetsDir, reportError);
    if (!result || stopped) return false;

    db.upsertSummary(epicId, result.summary, result.publishedAt, result.cursor);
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

async function readRegistryEntries(
  registryDir: string,
  reportError: (context: string, error: unknown) => void,
): Promise<RegistryEntry[]> {
  const files = await safeListJsonFiles(registryDir);
  const entries: RegistryEntry[] = [];

  for (const fileName of files) {
    const filePath = join(registryDir, fileName);
    const stat = await safeRegularFileStat(filePath);
    if (!stat) continue;
    try {
      const raw: unknown = JSON.parse(await readFile(filePath, "utf8"));
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      if (
        rec.v !== 1 ||
        typeof rec.epic_id !== "string" ||
        !EPIC_ID_PATTERN.test(rec.epic_id) ||
        typeof rec.dir !== "string" ||
        !isAbsolute(rec.dir) ||
        typeof rec.repo !== "string" ||
        typeof rec.registered_at !== "string"
      ) {
        continue;
      }
      entries.push({
        v: 1,
        epic_id: rec.epic_id,
        dir: rec.dir,
        repo: rec.repo,
        registered_at: rec.registered_at,
      });
    } catch (error) {
      reportError(`registry ${filePath}`, error);
    }
  }

  return entries;
}

/**
 * Reads `[offset .. fileSize)` and returns lines up to the final `\n` byte.
 * If no newline appears in the newly read range, returns `null` so a partial trailing line
 * waits for the next poll without advancing the offset.
 */
async function readCompleteLinesFromOffset(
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
    const lines = completeText.split("\n").filter((line) => line.length > 0);
    return {
      lines,
      nextOffset: offset + lastNewline + 1,
    };
  } finally {
    await handle.close();
  }
}

async function loadAndStageSummary(
  epicId: string,
  sourceDir: string,
  assetsDir: string,
  reportError: (context: string, error: unknown) => void,
): Promise<{
  summary: ExecutiveSummary;
  publishedAt: string;
  cursor: IngestCursor;
} | null> {
  const summaryPath = join(sourceDir, "summary", "executive-summary.json");
  const stat = await safeRegularFileStat(summaryPath);
  if (!stat) return null;

  let summary: ExecutiveSummary;
  try {
    summary = parse(executiveSummarySchema, JSON.parse(await readFile(summaryPath, "utf8")));
  } catch (error) {
    reportError(`summary ${summaryPath}`, error);
    return null;
  }

  if (summary.epic_id !== epicId) {
    reportError(`summary epic_id mismatch (${epicId})`, `got ${summary.epic_id}`);
    return null;
  }

  if (summary.assets.length > 0) {
    const srcAssetsDir = join(sourceDir, "summary", "assets");
    const srcAssetsStat = await safeRegularDirStat(srcAssetsDir);
    if (!srcAssetsStat) {
      reportError(`summary assets missing (${epicId})`, srcAssetsDir);
      return null;
    }
    const srcAssetsReal = await realpath(srcAssetsDir);

    await ensurePrivateDir(assetsDir);

    for (const asset of summary.assets) {
      if (!ASSET_NAME_PATTERN.test(asset.name) || asset.name.includes("/") || asset.name.includes("\\")) {
        reportError(`summary asset invalid name (${epicId})`, asset.name);
        return null;
      }

      const srcAssetPath = join(srcAssetsDir, asset.name);
      const assetStat = await safeRegularFileStat(srcAssetPath);
      if (!assetStat) {
        reportError(`summary asset missing or symlink (${epicId})`, srcAssetPath);
        return null;
      }

      const srcAssetReal = await realpath(srcAssetPath);
      if (!srcAssetReal.startsWith(srcAssetsReal + sep)) {
        reportError(`summary asset traversal rejected (${epicId})`, asset.name);
        return null;
      }

      const bytes = await readFile(srcAssetReal);
      if (bytes.length !== asset.bytes) {
        reportError(
          `summary asset byte count mismatch (${epicId}/${asset.name})`,
          `expected ${asset.bytes}, got ${bytes.length}`,
        );
        return null;
      }

      const digest = createHash("sha256").update(bytes).digest("hex");
      if (digest !== asset.sha256) {
        reportError(
          `summary asset sha256 mismatch (${epicId}/${asset.name})`,
          `expected ${asset.sha256}, got ${digest}`,
        );
        return null;
      }

      const ext = asset.name.slice(asset.name.lastIndexOf(".") + 1);
      const destPath = join(assetsDir, `${asset.sha256}.${ext}`);
      await writeVerifiedAsset(destPath, bytes);
    }
  }

  return {
    summary,
    publishedAt: summary.closed_at ?? new Date(stat.mtimeMs).toISOString(),
    cursor: {
      path: summaryPath,
      inode: stat.ino,
      offset: stat.size,
      mtime_ms: Math.trunc(stat.mtimeMs),
    },
  };
}

async function allStoredAssetsPresent(
  db: KaibaDb,
  epicId: string,
  assetsDir: string,
): Promise<boolean> {
  const assets = db.listAssetRecords(epicId);
  for (const asset of assets) {
    const ext = asset.name.slice(asset.name.lastIndexOf(".") + 1);
    const destPath = join(assetsDir, `${asset.sha256}.${ext}`);
    const stat = await safeRegularFileStat(destPath);
    if (!stat || stat.size !== asset.bytes) return false;
  }
  return true;
}

async function ensurePrivateDir(dirPath: string): Promise<void> {
  try {
    const st = await lstat(dirPath);
    if (st.isSymbolicLink()) throw new Error(`Refusing symlink directory at ${dirPath}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  }
  await mkdir(dirPath, { recursive: true, mode: 0o700 });
  await chmod(dirPath, 0o700);
}

async function writeVerifiedAsset(destPath: string, bytes: Buffer): Promise<void> {
  const existing = await safeRegularFileStat(destPath);
  if (existing && existing.size === bytes.length) return;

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

async function safeRegularFileStat(filePath: string) {
  try {
    const st = await lstat(filePath);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    return st;
  } catch {
    return null;
  }
}

async function safeRegularDirStat(dirPath: string) {
  try {
    const st = await lstat(dirPath);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    return st;
  } catch {
    return null;
  }
}

async function safeListJsonFiles(dirPath: string): Promise<string[]> {
  try {
    return (await readdir(dirPath)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
}
