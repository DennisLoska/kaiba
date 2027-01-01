import { Database } from "bun:sqlite";
import { afterEach } from "bun:test";
import { appendFile, chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { NodeQuery, SessionRecord } from "../../../server/sessions/adapter.ts";
import type { CliCall, RunCli } from "../../../server/sessions/processes.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

export async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-sessions-test-"));
  tempDirs.push(dir);
  return dir;
}

export async function writeLines(path: string, lines: readonly unknown[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
}

export const appendLine = (path: string, line: unknown) =>
  appendFile(path, `${JSON.stringify(line)}\n`);

export const uuid = (n: number) => `00000000-0000-4000-8000-${`${n}`.padStart(12, "0")}`;

export const claudeUser = (text: string, extra: Record<string, unknown> = {}) => ({
  type: "user",
  message: { role: "user", content: text },
  timestamp: "2026-01-05T10:00:00.000Z",
  ...extra,
});

export const claudeAssistant = (...content: unknown[]) => ({
  type: "assistant",
  message: { role: "assistant", content },
  timestamp: "2026-01-05T10:01:00.000Z",
});

export const codexItem = (item: Record<string, unknown>) => ({
  type: "event_msg",
  timestamp: "2026-01-05T10:01:00.000Z",
  payload: { type: "item_completed", item },
});

export function nodeQuery(extra: Partial<NodeQuery> = {}): NodeQuery {
  return {
    nodeId: "issue:43",
    issue: "43",
    issues: ["43", "44", "430"],
    epicId: "example-app-42",
    epicIssue: 42,
    epicRepo: "example/app",
    threadIds: new Set(),
    threadSessions: new Set(),
    worktrees: [],
    branches: new Set(),
    checkouts: [],
    sinceMs: 0,
    ...extra,
  };
}

export function sessionRecord(extra: Partial<SessionRecord> = {}): SessionRecord {
  return { nativeId: uuid(1), cwd: null, branch: null, title: null, prompt: "", updatedMs: 0, ...extra };
}

/** An empty process table, a PATH with every CLI, and a `run` that only records its calls. */
export async function makeHost(root: string) {
  const procDir = join(root, "proc");
  const bin = join(root, "bin");
  await mkdir(procDir, { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(join(procDir, "locks"), "");
  for (const name of ["claude", "codex", "opencode", "agy", "t3"]) {
    await writeFile(join(bin, name), "#!/bin/sh\nexit 1\n");
    await chmod(join(bin, name), 0o755);
  }
  const calls: CliCall[] = [];
  const run: RunCli = async (call) => {
    calls.push(call);
  };
  return {
    options: { env: { PATH: bin }, procDir, run },
    calls,
    bin,
    /** Shows a lock on `path` in the way of the kernel, with a device number that `stat` does not have. */
    async lock(path: string) {
      const { ino } = await stat(path);
      await writeFile(join(procDir, "locks"), `7: FLOCK  ADVISORY  WRITE 99 00:1e:${ino} 0 EOF\n`);
    },
    unlock: () => writeFile(join(procDir, "locks"), ""),
    async startProcess(pid: number, startTime: string) {
      await mkdir(join(procDir, `${pid}`), { recursive: true });
      const fields = ["S", ...Array.from({ length: 18 }, () => "0"), startTime, "0"];
      await writeFile(join(procDir, `${pid}`, "stat"), `${pid} (a (b) c) ${fields.join(" ")}\n`);
    },
  };
}

export function writeDatabase(path: string, sql: string, rows: readonly [string, ...unknown[]][]): void {
  const db = new Database(path, { create: true });
  if (sql) db.exec(sql);
  for (const [statement, ...values] of rows) db.query(statement).run(...(values as string[]));
  db.close();
}

export const OPENCODE_SCHEMA = `
  CREATE TABLE session_v2 (id TEXT, parent_id TEXT, directory TEXT, title TEXT, time_updated INTEGER,
    time_busy INTEGER, time_idle INTEGER);
  CREATE TABLE session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, data TEXT);
  CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT,
    time_created INTEGER, data TEXT);`;

/** Holds the lock of a writer, so every reader gets an error, until the returned function is called. */
export function lockDatabase(path: string): () => void {
  const db = new Database(path);
  db.exec("BEGIN EXCLUSIVE");
  return () => {
    db.exec("ROLLBACK");
    db.close();
  };
}

export type ProtobufField = readonly [number, number | string | Uint8Array];

export function protobuf(...fields: readonly ProtobufField[]): Uint8Array {
  const bytes: number[] = [];
  const varint = (value: number) => {
    let rest = value;
    while (rest >= 0x80) {
      bytes.push((rest % 0x80) + 0x80);
      rest = Math.floor(rest / 0x80);
    }
    bytes.push(rest);
  };
  for (const [field, value] of fields) {
    varint(field * 8 + (typeof value === "number" ? 0 : 2));
    if (typeof value === "number") varint(value);
    else {
      const content = typeof value === "string" ? new TextEncoder().encode(value) : value;
      varint(content.length);
      bytes.push(...content);
    }
  }
  return new Uint8Array(bytes);
}

/** Waits for something that happens in the background. */
export async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let tries = 0; tries < 300; tries += 1) {
    if (await check()) return;
    await Bun.sleep(10);
  }
  throw new Error(`Timed out: ${what}`);
}
