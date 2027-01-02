import { join } from "node:path";
import type { SessionEntry } from "../../src/shared/sessions.ts";
import {
  asModel,
  asRecord,
  asString,
  parseRecord,
  type SessionAdapter,
  toEntry,
  toolText,
} from "./adapter.ts";
import { TranscriptIndex, type TranscriptHead } from "./files.ts";
import { matchSessions } from "./match.ts";
import { isFileLocked, runCli } from "./processes.ts";
import { type AdapterOptions, checkResume, resume, toRecord } from "./resume.ts";
import { createModelReader, tailTranscript } from "./transcript.ts";

const MAX_PROMPT_CHARS = 16_000;

/** Codex: `<home>/sessions/<year>/<month>/<day>/rollout-<time>-<session>.jsonl`. */
export function createCodexAdapter(codexHome: string, options: AdapterOptions): SessionAdapter {
  const { env, procDir, run = runCli } = options;
  const index = new TranscriptIndex({
    root: join(codexHome, "sessions"),
    levels: [/^\d{4}$/, /^\d\d$/, /^\d\d$/],
    file: /^rollout-[\dT-]+-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/,
    parseHead: parseCodexHead,
  });
  // Codex removes the lock file with the lock. The kernel also drops the lock of a killed process.
  const isHeld = (id: string) =>
    isFileLocked(join(codexHome, "thread-writer-locks", `${id}.lock`), procDir);
  const readModel = createModelReader(index.root, (line) =>
    line.type === "turn_context" ? asModel(asRecord(line.payload)?.model) : null,
  );
  return {
    provider: "codex",
    list: async (node) =>
      matchSessions("codex", (await index.recent(node.sinceMs, node.onUnreadable)).map(toRecord), node),
    async tail(sessionId, cursor, onlyLast) {
      const file = await index.find(sessionId);
      return file && tailTranscript(file.path, index.root, cursor, parseCodexLine, onlyLast);
    },
    isHeld,
    async model(sessionId) {
      const file = await index.find(sessionId);
      return file && readModel(file.path);
    },
    sendMode: async (sessionId) =>
      checkResume("codex", env, (await index.find(sessionId))?.cwd, await isHeld(sessionId)),
    async send(sessionId, text, signal) {
      const cwd = (await index.find(sessionId))?.cwd;
      // Not `codex queue`: `codex exec` takes such a message and then ends without an answer.
      const args = ["exec", "resume", "--skip-git-repo-check", sessionId, "-"];
      await resume(run, { command: "codex", args, cwd, env, input: text, signal, ownGroup: true });
    },
  };
}

export function parseCodexHead(lines: readonly string[]): TranscriptHead {
  let cwd: string | null = null;
  let branch: string | null = null;
  let prompt = "";
  for (const text of lines) {
    const line = parseRecord(text);
    const payload = asRecord(line?.payload);
    if (!line || !payload) continue;
    if (line.type === "session_meta") {
      cwd ??= asString(payload.cwd);
      branch ??= asString(asRecord(payload.git)?.branch);
    }
    const message = codexMessage(line);
    if (message?.role === "user") {
      prompt = message.text.slice(0, MAX_PROMPT_CHARS);
      break;
    }
  }
  return { cwd, branch, title: null, prompt, done: cwd !== null && prompt !== "" };
}

/**
 * Only the events: `response_item` lines hold the same messages next to instructions that Codex added.
 * Before `item_completed`, Codex wrote `user_message` and `agent_message`.
 */
function codexMessage(
  line: Record<string, unknown>,
): { role: SessionEntry["role"]; text: string } | null {
  const payload = asRecord(line.payload);
  if (line.type !== "event_msg" || !payload) return null;
  if (payload.type === "user_message") return { role: "user", text: asString(payload.message) ?? "" };
  if (payload.type === "agent_message") {
    return { role: "assistant", text: asString(payload.message) ?? "" };
  }
  const item = payload.type === "item_completed" ? asRecord(payload.item) : null;
  if (!item) return null;
  switch (item.type) {
    case "UserMessage":
      return { role: "user", text: contentText(item.content) };
    case "AgentMessage":
      return { role: "assistant", text: contentText(item.content) };
    case "Reasoning":
      return null;
    case "CommandExecution": {
      const command = Array.isArray(item.command) ? item.command.at(-1) : item.command;
      return { role: "tool", text: toolText("Command", { command }) };
    }
    default: {
      const name = asString(item.tool) ?? asString(item.type) ?? "Tool";
      return { role: "tool", text: toolText(name, item.arguments ?? item) };
    }
  }
}

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map((part) => asString(asRecord(part)?.text) ?? "").join("\n");
}

export function parseCodexLine(line: Record<string, unknown>, id: string): (SessionEntry | null)[] {
  const message = codexMessage(line);
  return message ? [toEntry(id, message.role, message.text, asString(line.timestamp))] : [];
}
