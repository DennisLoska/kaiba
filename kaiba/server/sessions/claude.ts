import { join } from "node:path";
import type { SessionEntry } from "../../src/shared/sessions.ts";
import {
  asModel,
  asRecord,
  asString,
  type NodeQuery,
  parseRecord,
  type SessionAdapter,
  toEntry,
  toolText,
} from "./adapter.ts";
import { TranscriptIndex, type TranscriptHead } from "./files.ts";
import { matchSessions } from "./match.ts";
import { isHeldByClaude, runCli } from "./processes.ts";
import { type AdapterOptions, checkResume, resume, toRecord } from "./resume.ts";
import { createModelReader, tailTranscript } from "./transcript.ts";

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const MAX_PROMPT_CHARS = 16_000;

/** Claude Code: `<config>/projects/<folder>/<session>.jsonl`. */
export function createClaudeAdapter(claudeDir: string, options: AdapterOptions): SessionAdapter {
  const { env, procDir, run = runCli } = options;
  const index = new TranscriptIndex({
    root: join(claudeDir, "projects"),
    levels: [/^[^.]/],
    file: new RegExp(`^(${UUID})\\.jsonl$`),
    parseHead: parseClaudeHead,
  });
  const isHeld = (id: string) => isHeldByClaude(join(claudeDir, "sessions"), id, procDir);
  // A subagent can run with another model.
  const readModel = createModelReader(index.root, (line) =>
    line.type === "assistant" && line.isSidechain !== true ? asModel(asRecord(line.message)?.model) : null,
  );
  return {
    provider: "claudeAgent",
    list: async (node: NodeQuery) =>
      matchSessions("claudeAgent", (await index.recent(node.sinceMs, node.onUnreadable)).map(toRecord), node),
    async tail(sessionId, cursor, onlyLast) {
      const file = await index.find(sessionId);
      return file && tailTranscript(file.path, index.root, cursor, parseClaudeLine, onlyLast);
    },
    isHeld,
    async model(sessionId) {
      const file = await index.find(sessionId);
      return file && readModel(file.path);
    },
    sendMode: async (sessionId) =>
      checkResume("claude", env, (await index.find(sessionId))?.cwd, await isHeld(sessionId)),
    async send(sessionId, text, signal) {
      const cwd = (await index.find(sessionId))?.cwd;
      // Nobody can answer a permission prompt, so the CLI denies whatever would ask for one.
      const args = ["-p", "--permission-prompts", "none", "--resume", sessionId];
      await resume(run, { command: "claude", args, cwd, env, input: text, signal, ownGroup: true });
    },
  };
}

export function parseClaudeHead(lines: readonly string[]): TranscriptHead {
  let cwd: string | null = null;
  let branch: string | null = null;
  let title: string | null = null;
  let prompt = "";
  for (const text of lines) {
    const line = parseRecord(text);
    if (!line) continue;
    title ??= asString(line.customTitle);
    cwd ??= asString(line.cwd);
    branch ??= asString(line.gitBranch);
    if (prompt === "") {
      prompt = userText(line).join("\n").slice(0, MAX_PROMPT_CHARS);
    }
    if (cwd && prompt) break;
  }
  return {
    cwd,
    // Claude Code writes HEAD outside of a branch.
    branch: branch === "HEAD" ? null : branch,
    title,
    prompt,
    done: cwd !== null && prompt !== "",
  };
}

/** What the user wrote. Tool results and text that the harness added have the same type. */
function userText(line: Record<string, unknown>): string[] {
  if (line.type !== "user" || line.isMeta === true || line.isSidechain === true) return [];
  const content = asRecord(line.message)?.content;
  if (typeof content === "string") return [content];
  return Array.isArray(content) ? content.flatMap(textBlock) : [];
}

function textBlock(value: unknown): string[] {
  const block = asRecord(value);
  const text = block?.type === "text" ? asString(block.text) : null;
  return text ? [text] : [];
}

export function parseClaudeLine(
  line: Record<string, unknown>,
  id: string,
): (SessionEntry | null)[] {
  const ts = asString(line.timestamp);
  if (line.type === "user") return [toEntry(id, "user", userText(line).join("\n"), ts)];
  const content = asRecord(line.message)?.content;
  if (line.type !== "assistant" || line.isSidechain === true || !Array.isArray(content)) return [];
  return content.map((value, part) => {
    const block = asRecord(value);
    const entryId = `${id}.${part}`;
    if (block?.type === "tool_use") {
      return toEntry(entryId, "tool", toolText(asString(block.name) ?? "Tool", block.input), ts);
    }
    return toEntry(entryId, "assistant", textBlock(value).join(""), ts);
  });
}

