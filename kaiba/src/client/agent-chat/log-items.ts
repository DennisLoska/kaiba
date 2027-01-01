import type { SessionEntry } from "../../shared/sessions.ts";
import { formatDay } from "../inspector/format.ts";

/** One thing in the log: a message, or all tool calls between two messages. */
export interface LogItem {
  id: string;
  kind: "message" | "tools";
  /** Exactly one for a message. */
  entries: SessionEntry[];
  /** The day, when it is another one than that of the item before. */
  day: string | null;
}

export function logItems(entries: readonly SessionEntry[]): LogItem[] {
  const items: LogItem[] = [];
  let day: string | undefined;
  for (const entry of entries) {
    const last = items.at(-1);
    const today = entry.ts === null ? day : formatDay(entry.ts);
    const isNewDay = today !== undefined && today !== day;
    day = today;
    if (entry.role === "tool" && last?.kind === "tools" && !isNewDay) {
      last.entries.push({ ...entry });
      continue;
    }
    items.push({
      id: entry.id,
      kind: entry.role === "tool" ? "tools" : "message",
      entries: [{ ...entry }],
      day: isNewDay ? today : null,
    });
  }
  return items;
}
