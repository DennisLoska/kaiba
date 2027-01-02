import type { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { MAX_TAIL_ENTRIES, SESSION_PROVIDERS } from "../../src/shared/sessions.ts";
import { withoutOrigin } from "../../src/shared/origin.ts";
import { T3_DATABASE } from "../config.ts";
import { asModel, asRecord, asString, changedEntries, LAST_ROWS, type SessionAdapter, type SessionRecord, toEntry } from "./adapter.ts";
import { type OnUnreadable, readDatabase } from "./database.ts";
import { matchSessions } from "./match.ts";
import { findCommand, runCli } from "./processes.ts";
import { type AdapterOptions, resume, UNREADABLE, unsupported } from "./resume.ts";
import { type T3Reader, t3ReaderOf } from "./t3-reader.ts";

interface ThreadRow {
  readonly thread_id: string;
  readonly worktree: string | null;
  readonly branch: string | null;
}

/** A node names its threads also as they stand in a URL. */
function decoded(id: string): string {
  try {
    return decodeURIComponent(id);
  } catch {
    return id;
  }
}

const EXTENSIONS: Readonly<Record<string, string>> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };

/** What T3 Code itself writes below a message for its agent, so the page knows both by the same words. */
function attachmentLines(folder: string, json: string | null): string {
  const attachments: unknown = JSON.parse(json ?? "[]");
  if (!Array.isArray(attachments)) return "";
  return attachments
    .map((value) => {
      const attachment = asRecord(value);
      const id = asString(attachment?.id);
      const extension = EXTENSIONS[asString(attachment?.mimeType) ?? ""];
      if (!id || !extension) return "";
      return `\n\n[Attached image "${asString(attachment?.name) ?? "image"}" is saved at: ${join(folder, `${id}.${extension}`)}]`;
    })
    .join("");
}

/**
 * Whether T3 Code takes `text` as an answer to the open question of a thread only when it is the whole
 * message: a question that allows nothing but its options, or several of them, and `text` is one.
 */
function isBareOption(db: Database, threadId: string, text: string): boolean {
  const rows = db
    .query<{ questions: string | null }, [string]>(
      `SELECT (SELECT json_extract(i.payload_json, '$.questions') FROM orchestration_v2_projection_turn_items i
          WHERE i.node_id = r.node_id AND i.type = 'user_input_request' ORDER BY i.ordinal DESC LIMIT 1) AS questions
       FROM orchestration_v2_projection_runtime_requests r WHERE r.thread_id = ? AND r.status = 'pending'`,
    )
    .all(threadId)
    .flatMap(({ questions }) => (questions === null ? [] : [JSON.parse(questions) as unknown]));
  // A message answers one question, never several.
  const [questions] = rows;
  if (rows.length !== 1 || !Array.isArray(questions) || questions.length !== 1) return false;
  const question = asRecord(questions[0]);
  if (question?.allowCustomAnswer !== false && question?.multiSelect !== true) return false;
  const options = Array.isArray(question.options) ? question.options : [];
  return options.some((option) => {
    const { label, value } = asRecord(option) ?? {};
    return [label, value].some((name) => asString(name)?.trim() === text.trim());
  });
}

/** How long a list waits for a fresh reading. */
const PATIENCE_MS = 3_000;

/** What T3 Code knows about the threads of a node, so the sessions of the other providers match, too. */
export interface ThreadLinks {
  /** As `<provider>:<native ID>`. */
  readonly sessions: readonly string[];
  readonly worktrees: readonly string[];
  readonly branches: readonly string[];
}

export interface T3CodeAdapter extends SessionAdapter {
  resolveThreads(threadIds: ReadonlySet<string>, onUnreadable?: OnUnreadable): Promise<ThreadLinks>;
}

/** Only with `KAIBA_T3_SESSIONS`. Everything else works without T3 Code. */
export function createT3CodeAdapter(
  userdataDir: string,
  options: AdapterOptions,
  reader: T3Reader = t3ReaderOf(userdataDir),
): T3CodeAdapter {
  const { env, run = runCli } = options;
  const path = join(userdataDir, T3_DATABASE);

  const exists = (db: Database, id: string) =>
    db
      .query(
        `SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id = ? AND deleted_at IS NULL`,
      )
      .get(id) !== null;

  return {
    provider: "t3code",
    noInterrupt: "T3 Code runs this turn. Stop it there.",
    async resolveThreads(threadIds, onUnreadable) {
      const links = await readDatabase(path, userdataDir, (db) => {
        const thread = db.query<ThreadRow, [string]>(
          `SELECT json_extract(payload_json, '$.worktreePath') AS worktree,
             json_extract(payload_json, '$.branch') AS branch
           FROM orchestration_v2_projection_threads WHERE thread_id = ?`,
        );
        const native = db.query<{ driver: string; native_id: string | null }, [string]>(
          `SELECT driver, json_extract(payload_json, '$.nativeThreadRef.nativeId') AS native_id
           FROM orchestration_v2_projection_provider_threads WHERE thread_id = ?`,
        );
        const rows = [...threadIds].flatMap((id) => thread.get(id) ?? []);
        return {
          sessions: [...threadIds]
            .flatMap((id) => native.all(id))
            .filter(({ driver }) => (SESSION_PROVIDERS as readonly string[]).includes(driver))
            .flatMap(({ driver, native_id }) => (native_id ? [`${driver}:${native_id}`] : [])),
          worktrees: rows.flatMap(({ worktree }) => worktree ?? []),
          // Without a worktree, the branch is that of a checkout that other threads use, too.
          branches: rows.flatMap(({ worktree, branch }) => (worktree && branch ? [branch] : [])),
        };
      }, onUnreadable);
      return links ?? { sessions: [], worktrees: [], branches: [] };
    },
    async list(node) {
      // Never here: a search through all threads would stop the server for too long.
      const reading = await reader.readSoon(node.sinceMs, new Set([...node.threadIds].map(decoded)), PATIENCE_MS).then(
        ({ reading, isLate }) => {
          if (isLate) node.onUnreadable?.(new Error("The threads of T3 Code are old"));
          return reading;
        },
        (error) => {
          node.onUnreadable?.(error);
          return null;
        },
      );
      const threads = (reading?.threads ?? [])
        .filter(({ id, isSubagent }) => !isSubagent || node.threadIds.has(id))
        .map(
          ({ id, title, worktree, branch, updatedAt, natives, question }): SessionRecord => ({
            nativeId: id,
            cwd: worktree,
            branch: worktree ? branch : null,
            title,
            prompt: title,
            updatedMs: Date.parse(updatedAt),
            natives,
            question: question && { id: question.askedAt, ts: question.askedAt },
          }),
        );
      return matchSessions("t3code", threads, node);
    },
    async tail(sessionId, cursor, onlyLast) {
      const entries = await readDatabase(path, userdataDir, (db) => {
        if (!exists(db, sessionId)) return null;
        return db
          .query<
            { message_id: string; role: string; created_at: string; text: string | null; attachments: string | null },
            [string, number]
          >(
            `SELECT message_id, role, created_at, json_extract(payload_json, '$.text') AS text,
               json_extract(payload_json, '$.attachments') AS attachments
             FROM orchestration_v2_projection_messages
             WHERE thread_id = ? AND role IN ('user', 'assistant')
             ORDER BY created_at DESC, message_id DESC LIMIT ?`,
          )
          .all(sessionId, onlyLast ? LAST_ROWS : MAX_TAIL_ENTRIES)
          .reverse()
          .map(({ message_id, role, created_at, text, attachments }) => {
            const images = attachmentLines(join(userdataDir, "attachments"), attachments);
            return toEntry(message_id, role === "user" ? "user" : "assistant", `${text ?? ""}${images}`, created_at);
          });
      });
      return entries && changedEntries(entries.filter((entry) => entry !== null), cursor);
    },
    // T3 Code queues a message for a busy thread by itself.
    isHeld: async () => null,
    model: (sessionId) =>
      readDatabase(path, userdataDir, (db) => {
        const row = db
          .query<{ model: string | null }, [string]>(
            `SELECT json_extract(payload_json, '$.modelSelection.model') AS model
             FROM orchestration_v2_projection_threads WHERE thread_id = ? AND deleted_at IS NULL`,
          )
          .get(sessionId);
        return asModel(row?.model);
      }),
    async sendMode(sessionId) {
      if (!findCommand("t3", env)) return unsupported("`t3` is not on the PATH of Kaiba");
      const found = await readDatabase(path, userdataDir, (db) => exists(db, sessionId));
      if (found === null) return unsupported(UNREADABLE);
      return found
        ? { sendMode: "live", sendReason: null }
        : unsupported("This thread no longer exists");
    },
    async send(sessionId, text, signal) {
      const args = ["thread", "send", "--base-dir", dirname(userdataDir), sessionId, "-"];
      // Such an answer is a choice and no message, so it goes without the line that names its sender.
      const choice = withoutOrigin(text);
      const isChoice = choice !== text && (await readDatabase(path, userdataDir, (db) => isBareOption(db, sessionId, choice)));
      await resume(run, { command: "t3", args, cwd: userdataDir, env, input: isChoice ? choice : text, signal });
    },
  };
}
