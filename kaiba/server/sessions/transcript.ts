import { MAX_TAIL_ENTRIES, type SessionEntry } from "../../src/shared/sessions.ts";
import { parseRecord, type SessionTail } from "./adapter.ts";
import { openInside, readBytes } from "./files.ts";

const TAIL_BYTES = 1024 * 1024;
const LAST_BYTES = 64 * 1024;

interface FileCursor {
  readonly ino: number;
  /** Everything before it has been read. */
  readonly offset: number;
  /** `offset` is inside a line that is too long to read. */
  readonly inLongLine: boolean;
}

/** As far back as the search for the model of a long session goes. */
const MODEL_BYTES = 4 * 1024 * 1024;

/**
 * Finds the latest line of a transcript that `pick` finds a model in. It remembers where it was, so the
 * next look only reads what is new.
 */
export function createModelReader(root: string, pick: (line: Record<string, unknown>) => string | null) {
  const known = new Map<string, { ino: number; offset: number; model: string | null }>();
  return async (path: string): Promise<string | null> => {
    const file = await openInside(path, root);
    if (!file) return null;
    try {
      const { size, ino } = await file.stat();
      const before = known.get(path);
      const cursor = before && before.ino === ino && before.offset <= size ? before : null;
      const start = Math.max(cursor?.offset ?? 0, size - MODEL_BYTES);
      const bytes = await readBytes(file, start, size - start);
      // The last line may still be written.
      const end = bytes.lastIndexOf(10) + 1;
      let model: string | null = null;
      for (let lineEnd = end - 1; lineEnd > 0 && model === null; ) {
        const lineStart = bytes.lastIndexOf(10, lineEnd - 1) + 1;
        const text = bytes.toString("utf8", lineStart, lineEnd);
        const line = text.includes('"model"') ? parseRecord(text) : null;
        model = line && pick(line);
        lineEnd = lineStart - 1;
      }
      model ??= cursor?.model ?? null;
      known.set(path, { ino, offset: start + end, model });
      return model;
    } catch {
      return null;
    } finally {
      await file.close();
    }
  };
}

/** Turns one line into entries. `id` is unique for the line. */
export type ParseLine = (line: Record<string, unknown>, id: string) => (SessionEntry | null)[];

/** The latest entries of a JSONL transcript, or the lines that were added since `previous`. */
export async function tailTranscript(
  path: string,
  root: string,
  previous: unknown,
  parseLine: ParseLine,
  onlyLast = false,
): Promise<SessionTail | null> {
  const maxBytes = onlyLast ? LAST_BYTES : TAIL_BYTES;
  const file = await openInside(path, root);
  if (!file) return null;
  try {
    const { size, ino } = await file.stat();
    const known = previous as FileCursor | null;
    // Another file at this path, or a shorter one, starts again.
    const cursor = known && known.ino === ino && known.offset <= size ? known : null;
    const start = cursor?.offset ?? Math.max(0, size - maxBytes);
    let inLongLine = cursor ? cursor.inLongLine : start > 0;
    const bytes = await readBytes(file, start, Math.min(maxBytes, size - start));

    // The last line may still be written, so it waits for its end.
    const end = bytes.lastIndexOf(10) + 1;
    let offset = start + end;
    const entries: SessionEntry[] = [];
    let lineStart = 0;
    while (lineStart < end) {
      const lineEnd = bytes.indexOf(10, lineStart);
      if (inLongLine) inLongLine = false;
      else {
        const line = parseRecord(bytes.toString("utf8", lineStart, lineEnd));
        if (line) {
          for (const entry of parseLine(line, `${start + lineStart}`)) {
            if (entry) entries.push(entry);
          }
        }
      }
      lineStart = lineEnd + 1;
    }
    if (end === 0 && bytes.length === maxBytes) {
      inLongLine = true;
      offset = start + bytes.length;
    }
    const next: FileCursor = { ino, offset, inLongLine };
    return {
      entries: cursor ? entries : entries.slice(-MAX_TAIL_ENTRIES),
      reset: cursor === null,
      cursor: next,
    };
  } catch {
    return null;
  } finally {
    await file.close();
  }
}
