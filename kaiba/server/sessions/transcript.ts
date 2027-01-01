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
