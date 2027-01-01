import { afterEach, expect, test } from "bun:test";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../../server/config.ts";
import { type RunningKaibaServer, startServer } from "../../server/main.ts";
import type { EpicDetail, EpicListItem, EpicListResponse } from "../../src/shared/contracts.ts";
import type { NodeSessionsResponse } from "../../src/shared/sessions.ts";
import { claudeAssistant, claudeUser, makeHost, makeTempDir, uuid, writeLines } from "./sessions/helpers.ts";
import { T3Database } from "./sessions/t3-database.ts";
import { type Draft, EPIC, history, iso, PR } from "./waits/helpers.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const BOSS = "t3-thread://v2/local/boss";
const HOST = "flux.example.ts.net";
const SECRET = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");

/** A server over a home folder with a T3 Code, a `gh` and one registered epic. Each reading is far away. */
async function setup() {
  const root = await makeTempDir();
  const host = await makeHost(root);
  const repo = join(root, "app");
  const epicDir = join(repo, ".git/info/epics", EPIC);
  await mkdir(epicDir, { recursive: true });
  await mkdir(join(repo, "public"));
  await writeFile(join(repo, "public/favicon.svg"), "<svg><script>alert(1)</script></svg>");
  const t3 = new T3Database(join(root, "t3"));
  cleanups.push(() => t3.close());
  t3.thread("boss", { title: `orchestrator: Offline mode ${SECRET}`, worktree: repo, natives: [`claudeAgent:${uuid(1)}`] })
    .run("boss", { startedAt: iso(0) });
  t3.thread("a", { title: "implementer: Store", worktree: repo, branch: "feat/43-store", launchedFrom: "boss" }).run("a", { startedAt: iso(1) });
  await writeLines(join(root, "claude/projects/-repo", `${uuid(1)}.jsonl`), [
    claudeUser(`Run the epic with ${SECRET}`, { cwd: repo }),
    claudeAssistant({ type: "text", text: "I start" }),
  ]);
  await mkdir(join(root, "claude/sessions"));

  const gh = async (repository: unknown) => {
    await writeFile(join(host.bin, "gh.json"), JSON.stringify({ data: { repository } }));
    await writeFile(join(host.bin, "gh"), `#!/bin/sh\n/bin/cat '${join(host.bin, "gh.json")}'\n`);
    await chmod(join(host.bin, "gh"), 0o755);
  };
  const write = (...drafts: Draft[]) =>
    writeFile(join(epicDir, "events.jsonl"), history(...drafts).map((event) => `${JSON.stringify(event)}\n`).join(""));
  await gh({ i42: { state: "OPEN" } });
  await write();
  await mkdir(join(root, "world/registry"), { recursive: true });
  const entry = { v: 1, epic_id: EPIC, dir: epicDir, repo: "example/app", registered_at: iso(0) };
  await writeFile(join(root, "world/registry", `${EPIC}.json`), JSON.stringify(entry));

  const config = loadConfig({
    HOME: root,
    PATH: host.bin,
    CLAUDE_CONFIG_DIR: join(root, "claude"),
    T3_USERDATA_DIR: join(root, "t3"),
    KAIBA_T3_SESSIONS: "1",
    KAIBA_GITHUB: "1",
    KAIBA_AGENT_WORLD_DIR: join(root, "world"),
    KAIBA_PROC_DIR: host.options.procDir,
    KAIBA_DRM_DIR: join(root, "drm"),
    KAIBA_QUOTA_LEDGERS: "",
    KAIBA_PORT: "0",
    KAIBA_POLL_MS: "60000",
    KAIBA_WAIT_POLL_MS: "600000",
    KAIBA_TAILNET_HOST: HOST,
  });
  const start = () => {
    const server: RunningKaibaServer = startServer({ config });
    cleanups.push(() => server.stop());
    const get = async <T>(path: string) => (await (await fetch(server.url + path)).json()) as T;
    return {
      server,
      get,
      list: async (): Promise<EpicListItem | undefined> => (await get<EpicListResponse>("/api/epics")).epics[0],
      detail: () => get<EpicDetail>(`/api/epics/${EPIC}`),
      refresh: (headers: Record<string, string> = {}) =>
        fetch(`${server.url}/api/refresh`, { method: "POST", headers: { Origin: server.url, ...headers } }),
    };
  };
  return { start, gh, write, t3, epicDir };
}

test("the first answer after a start already has what was observed, and a refresh all that is new", async () => {
  const { start, gh, write } = await setup();
  const { list, detail, refresh, server } = start();
  // No waiting here: a page that is reloaded right after a restart must not see the event log alone.
  expect(await list()).toMatchObject({ orchestrator_url: BOSS, icon_url: `/api/epics/${EPIC}/icon`, prs: { merged: 0 }, status: "active" });
  expect((await detail()).truth).toMatchObject({ unread: [], coordinator: { role: "orchestrator", state: "running" } });

  await write({ min: 2, actor: "child:44", patch: { nodes: { "issue:44": { status: "waiting", pr: PR } } } });
  await gh({ i42: { state: "OPEN" }, p51: { state: "MERGED", mergedAt: iso(20), commits: { nodes: [] } } });
  const abort = new AbortController();
  const stream = await fetch(`${server.url}/api/stream`, { signal: abort.signal });
  const before = Date.now();
  const response = await refresh();
  expect(response.status).toBe(200);
  const { ok, refreshed_at } = (await response.json()) as { ok: boolean; refreshed_at: string };
  expect([ok, Date.parse(refreshed_at) >= before]).toEqual([true, true]);
  expect(await list()).toMatchObject({ nodes: { merged: 1, running: 2 }, prs: { open: 0, merged: 1 }, health: { done: 1, total: 2 } });
  let heard = "";
  for await (const chunk of stream.body ?? []) {
    heard += new TextDecoder().decode(chunk);
    if (heard.includes("epic.changed")) break;
  }
  abort.abort();
  expect(heard).toContain(`event: epic.changed\ndata: {"epic_id":"${EPIC}","last_seq":2}`);
}, 60_000);

test("every viewer can refresh, and no other site", async () => {
  const { refresh, server } = (await setup()).start();
  const viewer = { Host: HOST, "X-Forwarded-For": "100.64.0.1", "Tailscale-User-Login": "viewer@example.com" };
  expect((await refresh({ ...viewer, Origin: `https://${HOST}` })).status).toBe(200);
  expect((await refresh({ ...viewer, Origin: "https://evil.example" })).status).toBe(403);
  expect((await fetch(`${server.url}/api/refresh`, { method: "POST" })).status).toBe(403);
  const json = { "Content-Type": "application/json" };
  const withBody = { method: "POST", headers: { Origin: server.url, ...json }, body: "{}" };
  expect((await fetch(`${server.url}/api/refresh`, withBody)).status).toBe(200);
  expect((await fetch(`${server.url}/api/refresh`)).status).toBe(404);
}, 60_000);

test("the chat of the orchestrator has its session, and nobody else's", async () => {
  const { get, server } = (await setup()).start();
  const path = (node: string) => `/api/epics/${EPIC}/nodes/${node}/sessions`;
  const { sessions } = await get<NodeSessionsResponse>(path("orchestrator"));
  expect(sessions).toMatchObject([{ provider: "t3code", role: "orchestrator", matchType: "thread", sendMode: "live" }]);
  const stream = await fetch(`${server.url}/api/sessions/${sessions[0]?.id}/stream`);
  const reader = (stream.body as ReadableStream<Uint8Array>).getReader();
  const shown = new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  expect(shown).toContain("I start");
  expect(JSON.stringify(sessions) + shown).not.toContain(SECRET);
  // The same rules as for a node.
  const send = (headers: Record<string, string>) =>
    fetch(`${server.url}/api/sessions/${sessions[0]?.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `https://${HOST}`, Host: HOST, ...headers },
      body: '{"text":"Go on"}',
    });
  expect((await send({ "Tailscale-User-Login": "viewer@example.com" })).status).toBe(403);
  expect((await fetch(server.url + path("no-such-node"))).status).toBe(404);
  expect((await fetch(`${server.url}/api/epics/none/nodes/orchestrator/sessions`)).status).toBe(404);
}, 60_000);

test("an epic whose orchestrator nobody knows has a chat without a session", async () => {
  const { start, t3 } = await setup();
  t3.thread("a", { title: "Store" });
  const { get, list } = start();
  expect((await list())?.orchestrator_url).toBeNull();
  expect(await get<NodeSessionsResponse>(`/api/epics/${EPIC}/nodes/orchestrator/sessions`)).toEqual({ sessions: [] });
}, 60_000);

test("the logo of a repo runs nothing", async () => {
  const { server } = (await setup()).start();
  const url = `${server.url}/api/epics/${EPIC}/icon`;
  const response = await fetch(url);
  expect([response.status, response.headers.get("content-type")]).toEqual([200, "image/svg+xml"]);
  expect(response.headers.get("content-security-policy")).toContain("sandbox");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const etag = response.headers.get("etag") ?? "";
  expect((await fetch(url, { headers: { "If-None-Match": etag } })).status).toBe(304);
  expect((await fetch(`${server.url}/api/epics/none/icon`)).status).toBe(404);
}, 60_000);

test("a node knows a change of its status after a restart without GitHub", async () => {
  const { start, gh, write } = await setup();
  await write({ min: 2, actor: "child:44", patch: { nodes: { "issue:44": { status: "waiting", pr: PR } } } });
  await gh({ p51: { state: "MERGED", mergedAt: iso(20), commits: { nodes: [] } } });
  const first = start();
  expect((await first.list())?.nodes.merged).toBe(1);
  await first.server.stop();
  cleanups.pop();
  await gh(null);
  const { list, detail } = start();
  expect((await list())?.nodes.merged).toBe(1);
  expect((await detail()).truth.unread).toEqual(["GitHub for example/app"]);
}, 60_000);
