import { Database } from "bun:sqlite";
import { withOrigin } from "../../../src/shared/origin.ts";
import { describe, expect, test } from "bun:test";
import { mkdir, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { type NodeQuery, NotReadyError, type SessionAdapter } from "../../../server/sessions/adapter.ts";
import { createAntigravityAdapter, readField } from "../../../server/sessions/antigravity.ts";
import { createClaudeAdapter } from "../../../server/sessions/claude.ts";
import { createCodexAdapter } from "../../../server/sessions/codex.ts";
import { createOpenCodeAdapter } from "../../../server/sessions/opencode.ts";
import { isFileLocked, runCli } from "../../../server/sessions/processes.ts";
import { T3Reader } from "../../../server/sessions/t3-reader.ts";
import { createT3CodeAdapter } from "../../../server/sessions/t3code.ts";
import {
  claudeAssistant,
  claudeUser,
  codexItem,
  lockDatabase,
  makeHost,
  makeTempDir,
  nodeQuery,
  OPENCODE_SCHEMA,
  type ProtobufField,
  protobuf,
  until,
  uuid,
  writeDatabase,
  writeLines,
} from "./helpers.ts";
import { T3Database } from "./t3-database.ts";

const PROMPT = "Implement issue #43 of epic #42";
const signal = new AbortController().signal;

async function setUp() {
  const root = await makeTempDir();
  const repo = join(root, "repo");
  await mkdir(repo);
  const host = await makeHost(root);
  return { root, repo, host };
}

const roleAndText = async (adapter: SessionAdapter, id: string) =>
  (await adapter.tail(id, null))?.entries.map(({ role, text }) => `${role}: ${text}`);

/** What `list` could not read. */
async function problemsOf(adapter: SessionAdapter, query: Partial<NodeQuery> = {}): Promise<unknown[]> {
  const problems: unknown[] = [];
  await adapter.list(nodeQuery({ ...query, onUnreadable: (error) => problems.push(error) }));
  return problems;
}

describe("Claude Code", () => {
  async function setUpClaude() {
    const { root, repo, host } = await setUp();
    const dir = join(root, "claude");
    await writeLines(join(dir, "projects", "-repo", `${uuid(1)}.jsonl`), [
      { type: "custom-title", customTitle: "Store" },
      claudeUser("<system-reminder>", { isMeta: true }),
      claudeUser(PROMPT, { cwd: repo, gitBranch: "feat/store" }),
      claudeAssistant(
        { type: "thinking", thinking: "private" },
        { type: "text", text: "On it" },
        { type: "tool_use", name: "Read", input: { file_path: "/repo/a.ts" } },
      ),
      claudeUser("", { message: { content: [{ type: "tool_result", content: "file content" }] } }),
      claudeUser("from a subagent", { isSidechain: true }),
    ]);
    await mkdir(join(dir, "sessions"));
    return { dir, repo, host, adapter: createClaudeAdapter(dir, host.options) };
  }

  test("lists and tails a session without thinking, tool output and subagents", async () => {
    const { adapter, repo } = await setUpClaude();
    expect(await adapter.list(nodeQuery())).toMatchObject([
      { nativeId: uuid(1), title: "Store", branch: "feat/store", cwd: repo, matchType: "mention" },
    ]);
    expect(await roleAndText(adapter, uuid(1))).toEqual([
      `user: ${PROMPT}`,
      "assistant: On it",
      "tool: Read: /repo/a.ts",
    ]);
  });

  test("the last entry needs only the end of a long transcript", async () => {
    const { adapter, dir, repo } = await setUpClaude();
    const line = (n: number) => claudeAssistant({ type: "text", text: `${n} ${"x".repeat(1_000)}` });
    await writeLines(join(dir, "projects", "-repo", `${uuid(2)}.jsonl`), [
      claudeUser(PROMPT, { cwd: repo }),
      ...Array.from({ length: 150 }, (_, n) => line(n)),
      claudeAssistant({ type: "tool_use", name: "AskUserQuestion", input: { questions: [] } }),
    ]);
    const all = (await adapter.tail(uuid(2), null))?.entries ?? [];
    const few = (await adapter.tail(uuid(2), null, true))?.entries ?? [];
    expect(few.at(-1)).toEqual(all.at(-1));
    expect(few.at(-1)?.text).toBe("AskUserQuestion");
    expect(few.length).toBeLessThan(70);
  });

  test("is held only by a running process with the recorded start time", async () => {
    const { adapter, dir, host } = await setUpClaude();
    expect(await adapter.isHeld(uuid(1))).toBe(false);
    await writeFile(
      join(dir, "sessions", "77.json"),
      JSON.stringify({ pid: 77, sessionId: uuid(1), procStart: "500" }),
    );
    expect(await adapter.isHeld(uuid(1))).toBe(false);
    await host.startProcess(77, "500");
    expect(await adapter.isHeld(uuid(1))).toBe(true);
    expect(await adapter.isHeld(uuid(2))).toBe(false);
    await host.startProcess(77, "501");
    expect(await adapter.isHeld(uuid(1))).toBe(false);
  });

  test("does not call a session free when it cannot be certain", async () => {
    const { adapter, dir, host } = await setUpClaude();
    const entry = join(dir, "sessions", "77.json");
    await writeFile(entry, `{"sessionId":"${uuid(1)}`);
    // The process has ended, so its broken entry does not matter.
    expect(await adapter.isHeld(uuid(1))).toBe(false);
    await host.startProcess(77, "500");
    expect(await adapter.isHeld(uuid(1))).toBeNull();
    await writeFile(entry, " ".repeat(70_000));
    expect(await adapter.isHeld(uuid(1))).toBeNull();

    await writeFile(entry, JSON.stringify({ sessionId: uuid(1), procStart: "500" }));
    const procDir = join(dir, "no-proc");
    expect(await createClaudeAdapter(dir, { ...host.options, procDir }).isHeld(uuid(1))).toBeNull();
  });

  test("resumes with an argument array and the text on stdin", async () => {
    const { adapter, repo, host } = await setUpClaude();
    expect((await adapter.sendMode(uuid(1))).sendMode).toBe("when-idle");
    await adapter.send(uuid(1), "--help; $(id)", signal);
    expect(host.calls).toMatchObject([
      {
        command: join(host.bin, "claude"),
        args: ["-p", "--permission-prompts", "none", "--resume", uuid(1)],
        cwd: repo,
        input: "--help; $(id)",
      },
    ]);
  });

  test("says why it cannot send", async () => {
    const { dir, host } = await setUpClaude();
    const withoutCli = createClaudeAdapter(dir, { ...host.options, env: { PATH: "" } });
    expect(await withoutCli.sendMode(uuid(1))).toEqual({
      sendMode: "unsupported",
      sendReason: "`claude` is not on the PATH of Kaiba",
    });
    const adapter = createClaudeAdapter(dir, host.options);
    expect(await adapter.sendMode(uuid(2))).toMatchObject({ sendMode: "unsupported" });
    // Without the registry of a newer version, nobody can tell whether the session is free.
    const old = join(dir, "old");
    await writeLines(join(old, "projects", "a", `${uuid(3)}.jsonl`), [claudeUser(PROMPT, { cwd: dir })]);
    expect(await createClaudeAdapter(old, host.options).sendMode(uuid(3))).toEqual({
      sendMode: "unsupported",
      sendReason: "Kaiba cannot tell whether a process holds this session",
    });
  });

  test("a turn runs in a process group of its own, and nothing refuses a stop", async () => {
    const { adapter, host } = await setUpClaude();
    await adapter.send(uuid(1), "next", signal);
    expect(host.calls).toMatchObject([{ ownGroup: true }]);
    expect(adapter.noInterrupt).toBeUndefined();
  });
});

describe("Codex", () => {
  async function setUpCodex() {
    const { root, repo, host } = await setUp();
    const home = join(root, "codex");
    const day = join(home, "sessions", "2026", "01", "05");
    await writeLines(join(day, `rollout-2026-01-05T10-00-00-${uuid(1)}.jsonl`), [
      { type: "session_meta", payload: { id: uuid(1), cwd: repo, git: { branch: "feat/store" } } },
      { type: "response_item", payload: { type: "message", role: "user", content: [{ text: "AGENTS.md" }] } },
      codexItem({ type: "UserMessage", content: [{ type: "text", text: PROMPT }] }),
      codexItem({ type: "Reasoning", text: "private" }),
      codexItem({ type: "CommandExecution", command: ["bash", "-lc", "ls"], aggregated_output: "x" }),
      codexItem({ type: "McpToolCall", tool: "search", arguments: { query: "store" }, result: "x" }),
      codexItem({ type: "AgentMessage", content: [{ type: "Text", text: "Done" }] }),
    ]);
    await writeLines(join(day, `rollout-2026-01-05T11-00-00-${uuid(2)}.jsonl`), [
      { type: "session_meta", payload: { id: uuid(2), cwd: repo } },
      { type: "event_msg", payload: { type: "user_message", message: PROMPT } },
      { type: "event_msg", payload: { type: "agent_message", message: "Old format" } },
    ]);
    return { home, repo, host, adapter: createCodexAdapter(home, host.options) };
  }

  test("lists and tails both event formats without reasoning and output", async () => {
    const { adapter, repo } = await setUpCodex();
    const found = await adapter.list(nodeQuery());
    expect(found).toHaveLength(2);
    expect(found.find(({ nativeId }) => nativeId === uuid(1))).toMatchObject({
      cwd: repo,
      branch: "feat/store",
      prompt: PROMPT,
    });
    expect(await roleAndText(adapter, uuid(1))).toEqual([
      `user: ${PROMPT}`,
      "tool: Command: ls",
      "tool: search: store",
      "assistant: Done",
    ]);
    expect(await roleAndText(adapter, uuid(2))).toEqual([`user: ${PROMPT}`, "assistant: Old format"]);
  });

  test("is held while the writer lock is taken, and resumes over stdin", async () => {
    const { adapter, home, repo, host } = await setUpCodex();
    expect(await adapter.isHeld(uuid(1))).toBe(false);
    const lock = join(home, "thread-writer-locks", `${uuid(1)}.lock`);
    await writeLines(lock, []);
    expect(await adapter.isHeld(uuid(1))).toBe(false);
    await host.lock(lock);
    expect(await adapter.isHeld(uuid(1))).toBe(true);
    await adapter.send(uuid(1), "next", signal);
    expect(host.calls).toMatchObject([
      { args: ["exec", "resume", "--skip-git-repo-check", uuid(1), "-"], cwd: repo, input: "next" },
    ]);
  });

  test("a turn runs in a process group of its own, and nothing refuses a stop", async () => {
    const { adapter, host } = await setUpCodex();
    await adapter.send(uuid(1), "next", signal);
    expect(host.calls).toMatchObject([{ ownGroup: true }]);
    expect(adapter.noInterrupt).toBeUndefined();
  });
});

describe("OpenCode", () => {
  const session = "INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?, ?)";
  const message = "INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?)";
  const part = "INSERT INTO session_part VALUES (?, ?, ?, ?, ?, ?)";

  async function setUpOpenCode() {
    const { root, repo, host } = await setUp();
    const dir = join(root, "opencode");
    await mkdir(dir);
    writeDatabase(join(dir, "opencode.db"), OPENCODE_SCHEMA, [
      [session, "ses_a", null, repo, "Store", 5_000, 10, 20],
      [session, "ses_busy", null, repo, "Busy", 5_000, 30, 20],
      [session, "ses_child", "ses_a", repo, "Child", 5_000, null, null],
      [session, "ses_old", null, repo, "Old", 10, null, null],
      [message, "m1", "ses_a", "user", 1, 1_000, JSON.stringify({ text: PROMPT })],
      [message, "m2", "ses_a", "assistant", 2, 2_000, JSON.stringify({ content: [] })],
      [part, "m2", "ses_a", 0, "reasoning", 2_000, JSON.stringify({ text: "private" })],
      [part, "m2", "ses_a", 1, "tool", 2_000, JSON.stringify({ name: "shell", state: { input: { command: "ls" }, output: "x" } })],
      [part, "m2", "ses_a", 2, "text", 2_000, JSON.stringify({ text: "Done" })],
      [message, "m3", "ses_busy", "user", 1, 1_000, JSON.stringify({ text: PROMPT })],
    ]);
    return { dir, repo, host, adapter: createOpenCodeAdapter(dir, host.options) };
  }

  test("lists top-level sessions of the epic and tails them", async () => {
    const { adapter } = await setUpOpenCode();
    const found = await adapter.list(nodeQuery({ sinceMs: 1_000 }));
    expect(found.map(({ nativeId }) => nativeId).sort()).toEqual(["ses_a", "ses_busy"]);
    expect(await roleAndText(adapter, "ses_a")).toEqual([
      `user: ${PROMPT}`,
      "tool: shell: ls",
      "assistant: Done",
    ]);
  });

  test("finds the last entry without the whole session", async () => {
    const { adapter } = await setUpOpenCode();
    expect((await adapter.tail("ses_a", null, true))?.entries.at(-1)).toMatchObject({ id: "m2.2", text: "Done" });
  });

  test("sends only changed entries after the first tail", async () => {
    const { adapter, dir } = await setUpOpenCode();
    const first = await adapter.tail("ses_a", null);
    expect(first?.reset).toBe(true);
    expect(await adapter.tail("ses_a", first?.cursor)).toMatchObject({ reset: false, entries: [] });
    writeDatabase(join(dir, "opencode.db"), "", [
      ["UPDATE session_part SET data = ? WHERE ordinal = 2", JSON.stringify({ text: "Done, really" })],
    ]);
    expect(await adapter.tail("ses_a", first?.cursor)).toMatchObject({
      reset: false,
      entries: [{ id: "m2.2", text: "Done, really" }],
    });
  });

  test("says when the database cannot be read, and not when there is none", async () => {
    const { adapter, dir, host } = await setUpOpenCode();
    expect(await problemsOf(adapter)).toEqual([]);
    const unlock = lockDatabase(join(dir, "opencode.db"));
    expect(await problemsOf(adapter)).toHaveLength(1);
    unlock();
    expect(await problemsOf(adapter)).toEqual([]);
    expect(await problemsOf(createOpenCodeAdapter(join(dir, "missing"), host.options))).toEqual([]);
  });

  test("notices that a session was deleted", async () => {
    const { adapter, dir } = await setUpOpenCode();
    const first = await adapter.tail("ses_a", null);
    writeDatabase(join(dir, "opencode.db"), "", [["DELETE FROM session_v2 WHERE id = ?", "ses_a"]]);
    expect(await adapter.tail("ses_a", first?.cursor)).toBeNull();
    expect(await adapter.sendMode("ses_a")).toEqual({
      sendMode: "unsupported",
      sendReason: "Kaiba cannot read this session",
    });
    expect(adapter.send("ses_a", "next", signal)).rejects.toBeInstanceOf(NotReadyError);
  });

  test("waits for the end of a turn, as another server can run it", async () => {
    const { adapter, repo, host } = await setUpOpenCode();
    expect(await adapter.isHeld("ses_a")).toBe(false);
    expect(await adapter.isHeld("ses_busy")).toBe(true);
    expect(await adapter.isHeld("ses_missing")).toBeNull();
    await adapter.send("ses_a", "next", signal);
    expect(host.calls).toMatchObject([{ args: ["run", "--session", "ses_a"], cwd: repo, input: "next" }]);
  });

  test("a missing, linked or different database only means no sessions", async () => {
    const { root, host } = await setUp();
    const { dir } = await setUpOpenCode();
    const linked = join(root, "linked");
    await mkdir(linked);
    await symlink(join(dir, "opencode.db"), join(linked, "opencode.db"));
    const other = join(root, "other");
    await mkdir(other);
    writeDatabase(join(other, "opencode.db"), "CREATE TABLE a (b)", []);
    for (const path of [join(root, "missing"), linked, other]) {
      const adapter = createOpenCodeAdapter(path, host.options);
      expect(await adapter.list(nodeQuery())).toEqual([]);
      expect(await adapter.tail("ses_a", null)).toBeNull();
      expect((await adapter.sendMode("ses_a")).sendMode).toBe("unsupported");
    }
  });

  test("a turn keeps the signal to its direct child, and says why Kaiba cannot stop it", async () => {
    const { adapter, host } = await setUpOpenCode();
    await adapter.send("ses_a", "next", signal);
    expect(host.calls[0]?.ownGroup).not.toBe(true);
    expect(adapter.noInterrupt).toBe("OpenCode runs this turn in its own service, so Kaiba cannot stop it");
  });
});

describe("Antigravity", () => {
  const step = (time: number, ...fields: ProtobufField[]) =>
    protobuf([5, protobuf([1, protobuf([1, time])])], ...fields);

  async function setUpAntigravity() {
    const { root, repo, host } = await setUp();
    const dir = join(root, "agy");
    await mkdir(join(dir, "conversations"), { recursive: true });
    await mkdir(join(dir, "presence"));
    const summary = "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?)";
    const uris = JSON.stringify([pathToFileURL(repo).href]);
    writeDatabase(
      join(dir, "conversation_summaries.db"),
      `CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT,
        last_modified_time TEXT, parent_conversation_id TEXT)`,
      [
        [summary, uuid(1), "Store", uris, "2026-01-05 10:00:00.123456789+00:00", ""],
        [summary, uuid(2), "Child", uris, "2026-01-05 10:00:00+00:00", uuid(1)],
        [summary, "../../secret", "Bad", uris, "2026-01-05 10:00:00+00:00", ""],
      ],
    );
    const tool = protobuf(
      [1, protobuf([1, 1_767_607_200])],
      [4, protobuf([2, "run_command"], [3, '{"CommandLine":"ls","toolSummary":"List files"}'])],
    );
    const insert = "INSERT INTO steps VALUES (?, ?, ?)";
    writeDatabase(
      join(dir, "conversations", `${uuid(1)}.db`),
      "CREATE TABLE steps (idx INTEGER, step_type INTEGER, step_payload BLOB)",
      [
        [insert, 0, 14, step(1_767_607_200, [19, protobuf([2, PROMPT])])],
        [insert, 1, 132, protobuf([5, tool], [140, "output"])],
        [insert, 2, 101, step(1_767_607_201, [114, "system"])],
        [insert, 3, 15, step(1_767_607_202, [20, protobuf([1, "Done"])])],
      ],
    );
    await writeFile(join(dir, "presence", `${uuid(1)}.lock`), "");
    return { dir, repo, host, adapter: createAntigravityAdapter(dir, host.options) };
  }

  test("lists conversations and decodes their steps", async () => {
    const { adapter, repo } = await setUpAntigravity();
    expect(await adapter.list(nodeQuery())).toMatchObject([
      { nativeId: uuid(1), title: "Store", cwd: repo, prompt: PROMPT, matchType: "mention" },
    ]);
    expect(await roleAndText(adapter, uuid(1))).toEqual([
      `user: ${PROMPT}`,
      "tool: run_command: List files",
      "assistant: Done",
    ]);
    expect((await adapter.tail(uuid(1), null))?.entries[0]?.ts).toBe("2026-01-05T10:00:00.000Z");
    expect(await adapter.tail("../../secret", null)).toBeNull();
  });

  test("says when a database cannot be read, and not when there is none", async () => {
    const { adapter, dir, host } = await setUpAntigravity();
    const [prompt] = await readdir(join(dir, "conversations"));
    const unlockPrompt = lockDatabase(join(dir, "conversations", prompt ?? ""));
    expect(await problemsOf(adapter)).toHaveLength(1);
    // Without mentions, nobody needs the prompt.
    expect(await problemsOf(adapter, { mentionsSinceMs: Number.POSITIVE_INFINITY })).toEqual([]);
    unlockPrompt();
    expect(await problemsOf(adapter)).toEqual([]);
    const unlock = lockDatabase(join(dir, "conversation_summaries.db"));
    expect(await problemsOf(adapter)).toHaveLength(1);
    unlock();
    expect(await problemsOf(createAntigravityAdapter(join(dir, "missing"), host.options))).toEqual([]);
  });

  test("is held while the presence lock is taken, and passes the text as one argument", async () => {
    const { adapter, dir, repo, host } = await setUpAntigravity();
    expect(await adapter.isHeld(uuid(1))).toBe(false);
    await host.lock(join(dir, "presence", `${uuid(1)}.lock`));
    expect(await adapter.isHeld(uuid(1))).toBe(true);
    await adapter.send(uuid(1), "--help me", signal);
    expect(host.calls).toMatchObject([
      { args: ["--conversation", uuid(1), "--print=--help me"], cwd: repo },
    ]);
  });

  test("readField survives broken payloads", () => {
    const message = protobuf([1, 300], [2, protobuf([3, "text"])]);
    expect(readField(message, [1])).toBe(300);
    expect(readField(message, [9])).toBeNull();
    for (let length = 0; length < message.length; length += 1) {
      expect(() => readField(message.subarray(0, length), [2, 3])).not.toThrow();
    }
    expect(readField(new Uint8Array([0xff, 0xff, 0xff]), [1])).toBeNull();
  });

  test("a turn runs in a process group of its own, and nothing refuses a stop", async () => {
    const { adapter, host } = await setUpAntigravity();
    await adapter.send(uuid(1), "next", signal);
    expect(host.calls).toMatchObject([{ ownGroup: true }]);
    expect(adapter.noInterrupt).toBeUndefined();
  });
});

describe("T3 Code", () => {
  const THREAD = "mcp:launch:0123456789abcdef";

  async function setUpT3() {
    const { root, repo, host } = await setUp();
    const dir = join(root, "t3", "userdata");
    const time = "2026-01-05T10:00:00.000Z";
    new T3Database(dir)
      .thread(THREAD, { title: "Store", worktree: repo, branch: "feat/store", natives: [`codex:${uuid(1)}`] })
      .thread("in-project", { title: "Coordinator", branch: "feat/other" })
      .thread("sub", { title: "Child", worktree: repo, subagentOf: THREAD })
      .message("a", THREAD, "user", time, PROMPT)
      .message("b", THREAD, "assistant", "2026-01-05T10:01:00.000Z", "Done")
      .close();
    return { dir, repo, host, adapter: createT3CodeAdapter(dir, host.options, new T3Reader(dir, { ttlMs: 0 })) };
  }

  test("says when the database cannot be read, and not when there is none", async () => {
    const { adapter, dir, host } = await setUpT3();
    const problems: unknown[] = [];
    const resolve = () => adapter.resolveThreads(new Set([THREAD]), (error) => problems.push(error));
    await resolve();
    expect([problems, await problemsOf(adapter)]).toEqual([[], []]);
    const unlock = lockDatabase(join(dir, "statev2.sqlite"));
    expect((await resolve()).sessions).toEqual([]);
    expect(problems).toHaveLength(1);
    expect(await problemsOf(adapter)).toHaveLength(1);
    unlock();
    expect(await problemsOf(createT3CodeAdapter(join(dir, "missing"), host.options))).toEqual([]);
  });

  /** What `t3 thread send` gets for each message, with this open question on the thread. */
  async function sentWith(question: Record<string, unknown> | null, ...messages: string[]) {
    const { root, host } = await setUp();
    const dir = join(root, "t3", "userdata");
    const db = new T3Database(dir).thread(THREAD);
    const run = db.run(THREAD);
    if (question) db.ask(THREAD, run, "2026-01-05T10:02:00.000Z", [{ id: "q", question: "Which?", ...question }]);
    db.close();
    const adapter = createT3CodeAdapter(dir, host.options, new T3Reader(dir, { ttlMs: 0 }));
    for (const text of messages) await adapter.send(THREAD, text, new AbortController().signal);
    return host.calls.map(({ input }) => input);
  }
  const options = [{ label: "Yes" }, { label: "Keep it", value: "keep" }];
  const picked = (text: string) => withOrigin("user", text);

  // T3 Code takes such an answer only when the whole message is the option.
  test("sends a picked option without the origin line, to a question that takes nothing else", async () => {
    for (const question of [{ options, allowCustomAnswer: false }, { options, multiSelect: true }]) {
      expect(await sentWith(question, picked("Yes"), picked("Keep it"), picked(" keep "))).toEqual(["Yes", "Keep it", " keep "]);
    }
  });

  test("keeps the origin line on everything else", async () => {
    const closed = { options, allowCustomAnswer: false };
    const other = [picked("No"), picked("Yes, but wait"), withOrigin("automatic", "Go on")];
    expect(await sentWith(closed, ...other)).toEqual(other);
    // A question that takes free text gets the line, and so does a thread without a question.
    for (const question of [{ options }, null]) expect(await sentWith(question, picked("Yes"))).toEqual([picked("Yes")]);
  });

  test("links a thread to its native session, worktree and branch", async () => {
    const { adapter, repo } = await setUpT3();
    expect(await adapter.resolveThreads(new Set([THREAD]))).toEqual({
      sessions: [`codex:${uuid(1)}`],
      worktrees: [repo],
      branches: ["feat/store"],
    });
    expect((await adapter.resolveThreads(new Set(["in-project"]))).branches).toEqual([]);
  });

  test("names the images of a message in the words that T3 Code has for its agents", async () => {
    const { adapter, dir } = await setUpT3();
    const database = new Database(join(dir, "statev2.sqlite"));
    database.query("INSERT INTO orchestration_v2_projection_messages VALUES ('c', ?, 'user', '2026-01-05T10:02:00.000Z', ?)").run(
      THREAD,
      JSON.stringify({
        text: "Look",
        attachments: [
          { type: "image", id: "t-1", name: "Screenshot 1.png", mimeType: "image/png" },
          { type: "image", id: "t-2", name: "b", mimeType: "image/jpeg" },
          { type: "file", id: "t-3", name: "c.zip", mimeType: "application/zip" },
          null,
        ],
      }),
    );
    database.close();
    expect((await roleAndText(adapter, THREAD))?.at(-1)).toBe(
      `user: Look\n\n[Attached image "Screenshot 1.png" is saved at: ${dir}/attachments/t-1.png]\n\n[Attached image "b" is saved at: ${dir}/attachments/t-2.jpg]`,
    );
  });

  test("asks for a thread by its real ID, and says what it asks the user", async () => {
    const { dir, host } = await setUpT3();
    const asked: string[][] = [];
    const reader = new T3Reader(dir, { ttlMs: 0 });
    const readSoon = reader.readSoon.bind(reader);
    reader.readSoon = (sinceMs, ids, patienceMs) => {
      asked.push([...ids]);
      return readSoon(sinceMs, ids, patienceMs);
    };
    const database = new Database(join(dir, "statev2.sqlite"));
    database.exec(`INSERT INTO orchestration_v2_projection_runs VALUES ('r', '${THREAD}', 1, 'running', '2026-01-05T10:02:00.000Z', NULL, '{}');
      INSERT INTO orchestration_v2_projection_nodes VALUES ('n', '${THREAD}', 'r');
      INSERT INTO orchestration_v2_projection_runtime_requests VALUES ('q', '${THREAD}', 'n', 'command', 'pending', '2026-01-05T10:03:00.000Z');`);
    database.close();
    const threadIds = new Set([THREAD, encodeURIComponent(THREAD)]);
    const [session] = await createT3CodeAdapter(dir, host.options, reader).list(nodeQuery({ threadIds }));
    expect(asked).toEqual([[THREAD]]);
    expect(session).toMatchObject({ nativeId: THREAD, question: { ts: "2026-01-05T10:03:00.000Z" } });
  });

  test("lists, tails and sends live", async () => {
    const { adapter, dir, host } = await setUpT3();
    const found = await adapter.list(nodeQuery({ threadIds: new Set([THREAD]) }));
    expect(found).toMatchObject([{ nativeId: THREAD, matchType: "thread" }]);
    expect(await roleAndText(adapter, THREAD)).toEqual([`user: ${PROMPT}`, "assistant: Done"]);
    expect(await adapter.sendMode(THREAD)).toEqual({ sendMode: "live", sendReason: null });
    await adapter.send(THREAD, "next", signal);
    expect(host.calls).toMatchObject([
      { args: ["thread", "send", "--base-dir", join(dir, ".."), THREAD, "-"], input: "next" },
    ]);
  });

  test("a turn keeps the signal to its direct child, and says why Kaiba cannot stop it", async () => {
    const { adapter, host } = await setUpT3();
    await adapter.send(THREAD, "next", signal);
    expect(host.calls[0]?.ownGroup).not.toBe(true);
    expect(adapter.noInterrupt).toBe("T3 Code runs this turn. Stop it there.");
  });
});

test("a deleted T3 Code thread takes no messages and has no entries", async () => {
  const { root, host } = await setUp();
  writeDatabase(
    join(root, "statev2.sqlite"),
    `CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT);
     CREATE TABLE orchestration_v2_projection_messages (message_id TEXT, thread_id TEXT, role TEXT,
       created_at TEXT, payload_json TEXT);`,
    [
      ["INSERT INTO orchestration_v2_projection_threads VALUES ('gone', '2026-01-05')"],
      ["INSERT INTO orchestration_v2_projection_messages VALUES ('a', 'gone', 'user', '2026', '{}')"],
    ],
  );
  const adapter = createT3CodeAdapter(root, host.options);
  for (const id of ["gone", "never"]) {
    expect(await adapter.tail(id, null)).toBeNull();
    expect(await adapter.sendMode(id)).toEqual({
      sendMode: "unsupported",
      sendReason: "This thread no longer exists",
    });
  }
});

describe("processes", () => {
  test("isFileLocked is unknown without the table of the kernel", async () => {
    const root = await makeTempDir();
    expect(await isFileLocked(join(root, "a.lock"), join(root, "no-proc"))).toBeNull();
  });

  test("runCli uses no shell, writes stdin and reports a redacted error", async () => {
    const root = await makeTempDir();
    const call = { cwd: root, env: { PATH: process.env.PATH }, signal };
    const script = 'printf "%s|" "$@" > args; cat > input';
    await runCli({ ...call, command: "/bin/sh", args: ["-c", script, "sh", "$(id)", "a b"], input: "x; y" });
    expect(await Bun.file(join(root, "args")).text()).toBe("$(id)|a b|");
    expect(await Bun.file(join(root, "input")).text()).toBe("x; y");

    const failing = runCli({ ...call, command: "/bin/sh", args: ["-c", "echo password=hunter2 >&2; exit 3"] });
    const error = await failing.catch((reason: Error) => reason.message);
    expect(error).toBe("The agent ended with code 3. password=[redacted]");
    expect(runCli({ ...call, command: join(root, "missing"), args: [] })).rejects.toThrow("did not start");
  });

  test("runCli leaves out a line that is cut, as it can hold a part of a secret", async () => {
    const root = await makeTempDir();
    const run = (script: string) =>
      runCli({ command: "/bin/sh", args: ["-c", script], cwd: root, env: { PATH: process.env.PATH }, signal })
        .catch((reason: Error) => reason.message);
    const long = "printf 'password=%05000d' 7 >&2";
    expect(await run(`${long}; exit 3`)).toBe("The agent ended with code 3.");
    expect(await run(`${long}; echo >&2; echo No quota >&2; exit 3`)).toBe(
      "The agent ended with code 3. No quota",
    );
  });

  test("runCli ends the process when Kaiba stops", async () => {
    const root = await makeTempDir();
    const stop = new AbortController();
    const running = runCli({
      command: "/bin/sleep",
      args: ["30"],
      cwd: root,
      env: {},
      signal: stop.signal,
    });
    setTimeout(() => stop.abort(), 20);
    expect(running).rejects.toThrow("Kaiba stopped");
    await running.catch(() => {});
  });

  const isAlive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };

  /** The group of a process, from field 5 of its `stat`. */
  const groupOf = async (pid: number | "self") =>
    (await Bun.file(`/proc/${pid}/stat`).text()).split(") ").at(-1)?.split(" ")[2];

  /** Starts a turn whose shell writes the PID of its background child to `PID_FILE`. */
  async function startTurn(script: string, ownGroup: boolean) {
    const root = await makeTempDir();
    const pidFile = join(root, "pid");
    const stop = new AbortController();
    const outcome = runCli({
      command: "/bin/sh",
      args: ["-c", script.replace("PID_FILE", pidFile)],
      cwd: root,
      env: { PATH: process.env.PATH },
      signal: stop.signal,
      ownGroup,
    }).then(
      () => "ended normally",
      (error: Error) => error.message,
    );
    await until(async () => (await Bun.file(pidFile).text().catch(() => "")).endsWith("\n"), "the child");
    const grandchild = Number(await Bun.file(pidFile).text());
    return { outcome, grandchild, stop: () => stop.abort() };
  }

  /** A child that is still there keeps its PID, so this reaches no other process. */
  const killLeft = (pid: number) => {
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
  };

  test("runCli stops a background child of a turn along with the turn", async () => {
    const { outcome, grandchild, stop } = await startTurn("sleep 30 & echo $! > PID_FILE; wait", true);
    try {
      expect(await groupOf(grandchild)).not.toBe(await groupOf("self"));
      stop();
      await until(() => !isAlive(grandchild), "the end of the child");
      expect(await outcome).toBe("Kaiba stopped before the turn ended");
    } finally {
      killLeft(grandchild);
    }
  });

  // It writes its PID after the trap, so the stop cannot come before it ignores SIGTERM.
  const STUBBORN = `sh -c 'trap "" TERM; echo $$ > PID_FILE; exec sleep 30' >/dev/null 2>&1 & wait`;

  test("runCli kills a child that ignores SIGTERM once the turn is stopped", async () => {
    const { outcome, grandchild, stop } = await startTurn(STUBBORN, true);
    try {
      stop();
      expect(await outcome).toBe("Kaiba stopped before the turn ended");
      await until(() => !isAlive(grandchild), "the end of the child");
    } finally {
      killLeft(grandchild);
    }
  });

  test("runCli signals only the direct child without a group of its own", async () => {
    const script = "sleep 30 >/dev/null 2>&1 & echo $! > PID_FILE; wait";
    const { outcome, grandchild, stop } = await startTurn(script, false);
    try {
      expect(await groupOf(grandchild)).toBe(await groupOf("self"));
      stop();
      expect(await outcome).toBe("Kaiba stopped before the turn ended");
      await Bun.sleep(50);
      expect(isAlive(grandchild)).toBe(true);
    } finally {
      killLeft(grandchild);
    }
  });

  test("runCli leaves a background child alone when the turn ends by itself", async () => {
    const script = "sleep 30 >/dev/null 2>&1 & echo $! > PID_FILE";
    const { outcome, grandchild, stop } = await startTurn(script, true);
    try {
      expect(await outcome).toBe("ended normally");
      stop();
      await Bun.sleep(50);
      expect(isAlive(grandchild)).toBe(true);
    } finally {
      killLeft(grandchild);
    }
  });
});
