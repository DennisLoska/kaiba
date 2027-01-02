import { join } from "node:path";
import { MAX_TAIL_ENTRIES, type SessionEntry } from "../../src/shared/sessions.ts";
import {
  asModel,
  asRecord,
  asString,
  canMention,
  changedEntries,
  LAST_ROWS,
  parseRecord,
  type SessionAdapter,
  type SessionRecord,
  toEntry,
  toolText,
} from "./adapter.ts";
import { isoTime, readDatabase } from "./database.ts";
import { matchSessions } from "./match.ts";
import { runCli } from "./processes.ts";
import { type AdapterOptions, checkResume, resume } from "./resume.ts";

const MAX_PROMPT_CHARS = 16_000;

interface SessionRow {
  readonly directory: string;
  readonly time_busy: number | null;
  readonly time_idle: number | null;
}

interface MessageRow {
  readonly id: string;
  readonly type: string;
  readonly time_created: number;
  readonly data: string;
}

interface PartRow {
  readonly message_id: string;
  readonly ordinal: number;
  readonly type: string;
  readonly time_created: number;
  readonly data: string;
}

/**
 * OpenCode: the session tables of `<data>/opencode.db`. Its account and credential tables are next to
 * them, so every query names its tables and columns.
 */
export function createOpenCodeAdapter(dataDir: string, options: AdapterOptions): SessionAdapter {
  const { env, run = runCli } = options;
  const path = join(dataDir, "opencode.db");
  /** The first message of a session never changes. */
  const prompts = new Map<string, string>();

  const readSession = (id: string) =>
    readDatabase(path, dataDir, (db) =>
      db
        .query<SessionRow, [string]>(
          "SELECT directory, time_busy, time_idle FROM session_v2 WHERE id = ?",
        )
        .get(id),
    );
  const isBusy = (row: SessionRow | null): boolean | null =>
    row && row.time_busy !== null && (row.time_idle === null || row.time_idle < row.time_busy);

  return {
    provider: "opencode",
    noInterrupt: "OpenCode runs this turn in its own service, so Kaiba cannot stop it",
    async list(node) {
      const sessions = await readDatabase(path, dataDir, (db) => {
        const rows = db
          .query<{ id: string; directory: string; title: string | null; time_updated: number }, [number]>(
            `SELECT id, directory, title, time_updated FROM session_v2
             WHERE parent_id IS NULL AND time_updated >= ?`,
          )
          .all(Math.floor(node.sinceMs));
        const firstMessage = db.query<{ text: string | null }, [number, string]>(
          `SELECT substr(json_extract(data, '$.text'), 1, ?) AS text FROM session_message
           WHERE session_id = ? AND type = 'user' ORDER BY seq LIMIT 1`,
        );
        return rows.map((row): SessionRecord => {
          const isWanted = canMention(row.time_updated, node);
          const known = prompts.get(row.id);
          const prompt =
            known ?? (isWanted ? firstMessage.get(MAX_PROMPT_CHARS, row.id)?.text : null) ?? "";
          if (prompt) prompts.set(row.id, prompt);
          const { id: nativeId, directory: cwd, title, time_updated: updatedMs } = row;
          return { nativeId, cwd, branch: null, title, prompt, updatedMs };
        });
      }, node.onUnreadable);
      return matchSessions("opencode", sessions ?? [], node);
    },
    async tail(sessionId, cursor, onlyLast) {
      const entries = await readDatabase(path, dataDir, (db) => {
        if (!db.query("SELECT 1 FROM session_v2 WHERE id = ?").get(sessionId)) return null;
        const messages = db
          .query<MessageRow, [string, number]>(
            `SELECT id, type, time_created, data FROM session_message
             WHERE session_id = ? AND type IN ('user', 'assistant') ORDER BY seq DESC LIMIT ?`,
          )
          .all(sessionId, onlyLast ? LAST_ROWS : MAX_TAIL_ENTRIES)
          .reverse();
        const parts = db.query<PartRow, [string, string]>(
          `SELECT message_id, ordinal, type, time_created, data FROM session_part
           WHERE session_id = ? AND message_id = ? AND type IN ('text', 'tool') ORDER BY ordinal`,
        );
        return messages.flatMap((message) =>
          message.type === "user"
            ? [toEntry(message.id, "user", messageText(message.data), isoTime(message.time_created))]
            : parts.all(sessionId, message.id).map(partEntry),
        );
      });
      if (!entries) return null;
      return changedEntries(entries.filter((entry) => entry !== null).slice(-MAX_TAIL_ENTRIES), cursor);
    },
    isHeld: async (sessionId) => isBusy(await readSession(sessionId)),
    model: (sessionId) =>
      readDatabase(path, dataDir, (db) => {
        const chosen = () => {
          try {
            const row = db.query<{ model: string | null }, [string]>("SELECT model FROM session_v2 WHERE id = ?").get(sessionId);
            return asModel(parseRecord(row?.model ?? "")?.id);
          } catch {
            // An older OpenCode has no such column.
            return null;
          }
        };
        const row = db
          .query<{ data: string }, [string]>(
            "SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq DESC LIMIT 1",
          )
          .get(sessionId);
        return chosen() ?? asModel(asRecord(parseRecord(row?.data ?? "")?.model)?.id);
      }),
    async sendMode(sessionId) {
      const row = await readSession(sessionId);
      return checkResume("opencode", env, row?.directory, isBusy(row));
    },
    // Its server takes a message at any time, but T3 Code and `--standalone` run their own servers. A
    // second server starts a turn next to the running one, so this waits for the end of the turn.
    async send(sessionId, text, signal) {
      const cwd = (await readSession(sessionId))?.directory;
      const args = ["run", "--session", sessionId];
      await resume(run, { command: "opencode", args, cwd, env, input: text, signal });
    },
  };
}

const messageText = (data: string) => asString(parseRecord(data)?.text) ?? "";

function partEntry(part: PartRow): SessionEntry | null {
  const data = parseRecord(part.data);
  const id = `${part.message_id}.${part.ordinal}`;
  const ts = isoTime(part.time_created);
  if (part.type === "text") return toEntry(id, "assistant", asString(data?.text) ?? "", ts);
  const input = asRecord(data?.state)?.input;
  return toEntry(id, "tool", toolText(asString(data?.name) ?? "Tool", input), ts);
}
