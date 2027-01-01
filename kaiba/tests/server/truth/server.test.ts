import { afterEach, expect, test } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../../../server/config.ts";
import { KaibaDb } from "../../../server/db.ts";
import { type RunningKaibaServer, startServer } from "../../../server/main.ts";
import type { EpicDetail } from "../../../src/shared/contracts.ts";
import type { NodeSessionsResponse } from "../../../src/shared/sessions.ts";
import { claudeAssistant, claudeUser, makeHost, makeTempDir, uuid, writeLines } from "../sessions/helpers.ts";
import { T3Database } from "../sessions/t3-database.ts";
import { EPIC, history, iso, patch43, stateOf } from "../waits/helpers.ts";

/** A reading starts a process, which can take long on a busy host. */
async function until(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const end = Date.now() + 25_000;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`);
    await Bun.sleep(20);
  }
}

const servers: RunningKaibaServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.stop();
});

test("a change in T3 Code reaches an open page without an event", async () => {
  const root = await makeTempDir();
  const host = await makeHost(root);
  const userdata = join(root, "t3");
  const t3 = new T3Database(userdata);
  const repo = join(root, "app");
  await mkdir(join(repo, ".git/info/epics", EPIC), { recursive: true });
  const transcript = [
    claudeUser("Implement it", { cwd: repo, gitBranch: "feat/43-store" }),
    claudeAssistant({ type: "tool_use", name: "Read", input: { file_path: "/repo/a.ts" } }),
  ];
  await writeLines(join(root, "claude/projects/-repo", `${uuid(1)}.jsonl`), transcript);
  await mkdir(join(root, "claude/sessions"));
  t3
    .thread("a", { title: "Store agent", worktree: repo, branch: "feat/43-store", natives: [`claudeAgent:${uuid(1)}`] })
    .run("a", { status: "completed", startedAt: iso(0), endedAt: iso(5) });

  const config = loadConfig({
    HOME: root,
    PATH: host.bin,
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    T3_USERDATA_DIR: userdata,
    KAIBA_T3_SESSIONS: "auto",
    KAIBA_PROC_DIR: host.options.procDir,
    KAIBA_DB_PATH: join(root, "db/kaiba.sqlite"),
    KAIBA_PORT: "0",
    KAIBA_WAIT_POLL_MS: "200",
  });
  const events = history({ min: 10, actor: "child:43", patch: patch43({ status: "blocked" }) });
  const db = new KaibaDb(config.dbPath);
  const sourceDir = join(repo, ".git/info/epics", EPIC);
  db.reingestEpic({ epicId: EPIC, sourceDir, state: stateOf(events), events, hazards: [], handoffs: [], summary: null, cursors: [] });
  db.close();

  const server = startServer({ config });
  servers.push(server);
  const read = async () => (await (await fetch(`${server.url}/api/epics/${EPIC}`)).json()) as EpicDetail;
  const node = async () => (await read()).truth.nodes["issue:43"];
  await until(async () => (await node())?.thread?.linked_by === "branch", "the first reading");
  expect(await node()).toMatchObject({ status: "blocked", reason: "event", thread: { state: "idle" } });

  const abort = new AbortController();
  const stream = await fetch(`${server.url}/api/stream`, { signal: abort.signal });
  // Like the page, it only reads again when the stream says so.
  let page = await read();
  const reading = (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of stream.body ?? []) {
      if (decoder.decode(chunk).includes("waits.changed")) page = await read();
    }
  })().catch(() => {});

  t3.run("a", { startedAt: iso(20) });
  await until(() => page.truth.nodes["issue:43"]?.status === "running", "the change on the page");
  const after = page;
  expect(after.truth.nodes["issue:43"]).toMatchObject({ status: "running", reason: "thread" });
  expect(after.state.nodes["issue:43"]?.status).toBe("blocked");
  const list = (await (await fetch(`${server.url}/api/epics`)).json()) as { epics: EpicDetail[] };
  expect(list.epics[0]?.health).toMatchObject({ state: "running", running: 2, total: 2 });
  abort.abort();
  await reading;

  // One entry for the thread and its transcript, by the link that only the branch gives.
  const response = await fetch(`${server.url}/api/epics/${EPIC}/nodes/issue%3A43/sessions`);
  const { sessions } = (await response.json()) as NodeSessionsResponse;
  expect(sessions).toMatchObject([{ provider: "t3code", title: "Store agent", matchType: "thread", sendMode: "live" }]);
  t3.close();
}, 60_000);
