import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MAX_TAIL_ENTRIES, type SessionEntry } from "../../src/shared/sessions.ts";
import {
  canMention,
  changedEntries,
  LAST_ROWS,
  parseRecord,
  type SessionAdapter,
  type SessionRecord,
  toEntry,
  toolText,
} from "./adapter.ts";
import { isoTime, type OnUnreadable, readDatabase } from "./database.ts";
import { matchSessions } from "./match.ts";
import { isFileLocked, runCli } from "./processes.ts";
import { type AdapterOptions, checkResume, resume } from "./resume.ts";

const CONVERSATION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MAX_PROMPT_CHARS = 16_000;
const MAX_STEP_BYTES = 1024 * 1024;

const USER_STEP = 14;
const AGENT_STEP = 15;

interface StepRow {
  readonly idx: number;
  readonly step_type: number;
  readonly step_payload: Uint8Array | null;
}

/** Antigravity CLI: an index of its conversations, and one database of protobuf steps for each. */
export function createAntigravityAdapter(dataDir: string, options: AdapterOptions): SessionAdapter {
  const { env, procDir, run = runCli } = options;
  const prompts = new Map<string, string>();

  const readSteps = (id: string, order: "ASC" | "DESC", limit: number, onUnreadable?: OnUnreadable) =>
    CONVERSATION_ID.test(id)
      ? readDatabase(join(dataDir, "conversations", `${id}.db`), dataDir, (db) =>
          db
            .query<StepRow, [number, number]>(
              `SELECT idx, step_type, step_payload FROM steps
               WHERE length(step_payload) <= ? ORDER BY idx ${order} LIMIT ?`,
            )
            .all(MAX_STEP_BYTES, limit),
          onUnreadable,
        )
      : Promise.resolve(null);

  /** Undefined when the conversation cannot be read, and null when it has no folder. */
  const readFolder = async (id: string): Promise<string | null | undefined> => {
    const found = await readDatabase(join(dataDir, "conversation_summaries.db"), dataDir, (db) => {
      const row = db
        .query<{ workspace_uris: string }, [string]>(
          "SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?",
        )
        .get(id);
      return row && { folder: firstFolder(row.workspace_uris) };
    });
    return found?.folder;
  };

  const readPrompt = async (id: string, onUnreadable?: OnUnreadable): Promise<string> => {
    const known = prompts.get(id);
    if (known !== undefined) return known;
    const steps = (await readSteps(id, "ASC", 3, onUnreadable)) ?? [];
    const first = steps.find(({ step_type }) => step_type === USER_STEP);
    const prompt = (first && stepEntry(first)?.text)?.slice(0, MAX_PROMPT_CHARS) ?? "";
    if (prompt) prompts.set(id, prompt);
    return prompt;
  };

  const isHeld = async (id: string) =>
    CONVERSATION_ID.test(id) ? isFileLocked(join(dataDir, "presence", `${id}.lock`), procDir) : null;

  return {
    provider: "antigravity",
    async list(node) {
      const rows = await readDatabase(join(dataDir, "conversation_summaries.db"), dataDir, (db) =>
        db
          .query<
            { conversation_id: string; title: string; workspace_uris: string; updated: string },
            []
          >(
            `SELECT conversation_id, title, workspace_uris, last_modified_time AS updated
             FROM conversation_summaries WHERE parent_conversation_id = ''`,
          )
          .all(),
        node.onUnreadable,
      );
      const sessions: SessionRecord[] = [];
      for (const row of rows ?? []) {
        const updatedMs = Date.parse(row.updated.replace(" ", "T"));
        if (!(updatedMs >= node.sinceMs) || !CONVERSATION_ID.test(row.conversation_id)) continue;
        sessions.push({
          nativeId: row.conversation_id,
          cwd: firstFolder(row.workspace_uris),
          branch: null,
          title: row.title || null,
          prompt: canMention(updatedMs, node) ? await readPrompt(row.conversation_id, node.onUnreadable) : "",
          updatedMs,
        });
      }
      return matchSessions("antigravity", sessions, node);
    },
    async tail(sessionId, cursor, onlyLast) {
      const steps = await readSteps(sessionId, "DESC", onlyLast ? LAST_ROWS : MAX_TAIL_ENTRIES);
      if (!steps) return null;
      return changedEntries(
        steps.reverse().map(stepEntry).filter((entry) => entry !== null),
        cursor,
      );
    },
    isHeld,
    // Its steps name no model in a form that Kaiba reads.
    model: async () => null,
    sendMode: async (sessionId) =>
      checkResume("agy", env, await readFolder(sessionId), await isHeld(sessionId)),
    async send(sessionId, text, signal) {
      const cwd = await readFolder(sessionId);
      // It reads no plain text from stdin. As one argument with `=`, the text cannot be an option.
      const args = ["--conversation", sessionId, `--print=${text}`];
      await resume(run, { command: "agy", args, cwd, env, signal, ownGroup: true });
    },
  };
}

function firstFolder(uris: string): string | null {
  try {
    const [uri] = JSON.parse(uris) as unknown[];
    return typeof uri === "string" ? fileURLToPath(uri) : null;
  } catch {
    return null;
  }
}

/** The field numbers are those of Antigravity CLI 1.6. Another layout only gives fewer entries. */
function stepEntry(step: StepRow): SessionEntry | null {
  const payload = step.step_payload;
  if (!payload) return null;
  const seconds = readField(payload, [5, 1, 1]);
  const ts = typeof seconds === "number" ? isoTime(seconds * 1000) : null;
  const id = `${step.idx}`;
  if (step.step_type === USER_STEP) return toEntry(id, "user", readText(payload, [19, 2]), ts);
  if (step.step_type === AGENT_STEP) return toEntry(id, "assistant", readText(payload, [20, 1]), ts);
  const tool = readText(payload, [5, 4, 2]);
  return tool ? toEntry(id, "tool", toolText(tool, parseRecord(readText(payload, [5, 4, 3]))), ts) : null;
}

function readText(bytes: Uint8Array, path: readonly number[]): string {
  const value = readField(bytes, path);
  return value instanceof Uint8Array ? new TextDecoder().decode(value) : "";
}

/** The first protobuf field at `path`: a number, or the bytes of a text or a message. */
export function readField(
  bytes: Uint8Array,
  path: readonly number[],
): number | Uint8Array | null {
  const [wanted, ...rest] = path;
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 70 && at < bytes.length; shift += 7) {
      const byte = bytes[at++] as number;
      value += (byte & 0x7f) * 2 ** shift;
      if (byte < 0x80) return value;
    }
    return Number.NaN;
  };
  while (at < bytes.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    let value: number | Uint8Array | null = null;
    switch (tag % 8) {
      case 0:
        value = varint();
        break;
      case 1:
        at += 8;
        break;
      case 2: {
        const length = varint();
        if (!(at + length <= bytes.length)) return null;
        value = bytes.subarray(at, at + length);
        at += length;
        break;
      }
      case 5:
        at += 4;
        break;
      default:
        return null;
    }
    if (field !== wanted) continue;
    if (rest.length === 0) return value;
    return value instanceof Uint8Array ? readField(value, rest) : null;
  }
  return null;
}
