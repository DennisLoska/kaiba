import { afterEach, describe, expect, test } from "bun:test";
import { withOrigin } from "../../../src/shared/origin.ts";
import { appendFile, mkdir, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../../../server/config.ts";
import { startServer } from "../../../server/main.ts";
import { createSessionService } from "../../../server/sessions/service.ts";
import type { EpicDetail, EpicListResponse } from "../../../src/shared/contracts.ts";
import type { NodeSessionsResponse } from "../../../src/shared/sessions.ts";
import type { NudgeResponse } from "../../../src/shared/waits.ts";
import { claudeUser, makeHost, makeTempDir, until, uuid, writeLines } from "../sessions/helpers.ts";
import { type Draft, EPIC, history } from "./helpers.ts";

const TAILNET = "flux.example.ts.net";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * The real server over an epic from long ago, in which `issue:43` and `issue:44` wait. Each has a Claude
 * Code session by its thread, and the one of `issue:45` only mentions `issue:43`.
 */
async function start(env: Record<string, string> = {}) {
  const home = await makeTempDir();
  const host = await makeHost(home);
  const repo = join(home, "repo");
  await mkdir(repo);
  const projects = join(home, ".claude", "projects", "-repo");
  await mkdir(join(home, ".claude", "sessions"), { recursive: true });
  const prompts = ["Store", "Sync", "Implement issue #43 of epic #42"];
  for (const [index, prompt] of prompts.entries()) {
    const file = join(projects, `${uuid(index + 1)}.jsonl`);
    await writeLines(file, [claudeUser(prompt, { cwd: repo })]);
    const time = new Date("2026-01-05T10:02:00.000Z");
    await utimes(file, time, time);
  }

  const thread = (n: number) => ({ url: `t3-thread://v2/here/${uuid(n)}`, status: "completed" });
  const drafts: Draft[] = [
    {
      min: 1,
      patch: {
        nodes: {
          "issue:43": { status: "waiting", thread: thread(1) },
          "issue:44": { status: "waiting", thread: thread(2) },
        },
      },
    },
  ];
  const epicDir = join(home, "epic");
  const eventsFile = join(epicDir, "events.jsonl");
  await writeLines(eventsFile, history(...drafts));
  await writeLines(join(home, "world", "registry", `${EPIC}.json`), [
    { v: 1, epic_id: EPIC, dir: epicDir, repo: "example/app", registered_at: "2026-01-05T10:00:00.000Z" },
  ]);
  const config = loadConfig({
    HOME: home,
    PATH: host.bin,
    KAIBA_PORT: "0",
    KAIBA_POLL_MS: "50",
    KAIBA_WAIT_POLL_MS: "50",
    KAIBA_AGENT_WORLD_DIR: join(home, "world"),
    KAIBA_DIST_DIR: join(home, "dist"),
    KAIBA_DRM_DIR: join(home, "drm"),
    KAIBA_PROC_DIR: host.options.procDir,
    KAIBA_QUOTA_LEDGERS: "",
    KAIBA_TAILNET_HOST: TAILNET,
    ...env,
  });
  const server = startServer({
    config,
    createSessions: (given, db) =>
      createSessionService(given, db, { run: host.options.run, delivery: { retryMs: 20 } }),
  });
  cleanups.push(async () => {
    await server.stop();
    await rm(home, { recursive: true, force: true });
  });
  const detail = async () => (await (await fetch(`${server.url}/api/epics/${EPIC}`)).json()) as EpicDetail;
  const wait = async () => (await detail()).waits?.find(({ node }) => node === "issue:43");
  await until(async () => Boolean((await wait())?.offer), "the offer");

  const nudge = (
    body: unknown,
    headers: Record<string, string | undefined> = {},
    path = `/api/epics/${EPIC}/nodes/issue%3A43/nudge`,
  ) => {
    const all = { Origin: server.url, "Content-Type": "application/json", ...headers };
    const sent = Object.entries(all).filter((entry): entry is [string, string] => entry[1] !== undefined);
    return fetch(server.url + path, {
      method: "POST",
      headers: sent,
      body: typeof body === "string" ? new TextEncoder().encode(body) : new TextEncoder().encode(JSON.stringify(body)),
    });
  };
  const request = async () => {
    const offered = await wait();
    return { waitId: offered?.id ?? "", sessionId: offered?.offer?.targets[0]?.sessionId ?? "" };
  };
  const append = (...more: Draft[]) => {
    const all = history(...drafts, ...more);
    const lines = all.slice(1 + drafts.length).map((event) => `${JSON.stringify(event)}\n`);
    drafts.push(...more);
    return appendFile(eventsFile, lines.join(""));
  };
  const idsOf = async (node: string) => {
    const response = await fetch(`${server.url}/api/epics/${EPIC}/nodes/${node}/sessions`);
    return ((await response.json()) as NodeSessionsResponse).sessions;
  };
  return { server, host, detail, wait, nudge, request, append, idsOf, epicDir };
}

describe("POST /api/epics/:id/nodes/:node/nudge", () => {
  test("sends the offered text once", async () => {
    const { server, host, detail, wait, nudge, request } = await start();
    const offered = await wait();
    expect(offered).toMatchObject({ id: "event:2", level: "stuck", offer: { targets: [{ provider: "claudeAgent" }] } });
    const list = (await (await fetch(`${server.url}/api/epics`)).json()) as EpicListResponse;
    expect(list.epics[0]?.waits).toMatchObject({ warning: 0, stuck: 2 });

    const body = await request();
    const response = await nudge(body);
    expect(response.status).toBe(202);
    const { message } = (await response.json()) as NudgeResponse;
    expect(message).toMatchObject({ wait_id: "event:2", node: "issue:43", automatic: false, session_id: body.sessionId });
    expect(message.text).toBe(offered?.offer?.text ?? "");
    await until(async () => (await detail()).wait_messages[0]?.status === "delivered", "the delivery");
    expect(host.calls).toMatchObject([{ command: join(host.bin, "claude"), input: withOrigin("automatic", message.text) }]);

    const again = await nudge(body);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "A message was already sent for this wait" });
    expect(host.calls).toHaveLength(1);
  });

  test("needs the origin, JSON and an operator", async () => {
    const { host, detail, nudge, request } = await start({ KAIBA_OPERATORS: "alice@example.com" });
    const body = await request();
    expect((await nudge(body, { Origin: undefined })).status).toBe(403);
    expect((await nudge(body, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await nudge(body, { "Content-Type": "text/plain" })).status).toBe(415);
    expect((await nudge(body, { "Content-Type": undefined })).status).toBe(415);
    const proxied = { Host: TAILNET, Origin: `https://${TAILNET}`, "X-Forwarded-For": "100.64.0.2" };
    expect((await nudge(body, proxied)).status).toBe(403);
    expect((await nudge(body, { ...proxied, "Tailscale-User-Login": "mallory@example.com" })).status).toBe(403);
    expect(host.calls).toEqual([]);
    expect((await detail()).wait_messages).toEqual([]);
    expect((await nudge(body, { ...proxied, "Tailscale-User-Login": "alice@example.com" })).status).toBe(202);
  });

  test("refuses a body that is not valid, and a node that does not exist", async () => {
    const { host, nudge, request } = await start();
    const body = await request();
    for (const wrong of ["", "[]", "{", {}, { ...body, waitId: 1 }, { ...body, sessionId: "../x" }, { waitId: "x".repeat(2_000), sessionId: body.sessionId }]) {
      expect((await nudge(wrong)).status).toBe(400);
    }
    expect((await nudge(body, {}, `/api/epics/${EPIC}/nodes/issue:99/nudge`)).status).toBe(404);
    expect((await nudge(body, {}, "/api/epics/example-app-77/nodes/issue:43/nudge")).status).toBe(404);
    expect(host.calls).toEqual([]);
  });

  test("refuses a session that only mentions the node, and one of another node", async () => {
    const { host, detail, nudge, request, idsOf } = await start();
    const { waitId, sessionId } = await request();
    const own = await idsOf("issue:43");
    expect(own.map(({ matchType }) => matchType)).toEqual(["thread", "mention"]);
    const [other] = await idsOf("issue:44");
    for (const id of [own[1]?.id, other?.id, "0".repeat(32)]) {
      expect(id).not.toBe(sessionId);
      const response = await nudge({ waitId, sessionId: id });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: "This session cannot take the message" });
    }
    expect(host.calls).toEqual([]);
    expect((await detail()).wait_messages).toEqual([]);
  });

  test("refuses a wait that is over", async () => {
    const { host, wait, nudge, request, append } = await start();
    const body = await request();
    await append({ min: 5, patch: { nodes: { "issue:43": { status: "merged" } } } });
    await until(async () => (await wait()) === undefined, "the end of the wait");
    const response = await nudge(body);
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "This wait is over" });
    expect(host.calls).toEqual([]);
  });

  test("the stream says when the waits have changed", async () => {
    const { server, append } = await start();
    // The change that brought the offer is published at the end of its reading.
    await server.waits.refresh();
    const abort = new AbortController();
    let text = "";
    const reading = (async () => {
      const response = await fetch(`${server.url}/api/stream`, { signal: abort.signal });
      for await (const chunk of response.body?.pipeThrough(new TextDecoderStream()) ?? []) text += chunk;
    })().catch(() => {});
    await until(() => text.includes("event: world"), "the start of the stream");
    expect(text).not.toContain("waits.changed");
    await append({ min: 5, patch: { nodes: { "issue:43": { status: "merged" } } } });
    await until(() => text.includes(`event: waits.changed\ndata: {"epic_id":"${EPIC}"}`), "the change");
    abort.abort();
    await reading;
  });
});

test("waits from before the start get no automatic message from the real server", async () => {
  const { server, host, detail } = await start({ KAIBA_WAIT_AUTO_MESSAGE: "1" });
  await server.waits.refresh();
  await server.waits.refresh();
  expect(host.calls).toEqual([]);
  expect((await detail()).wait_messages).toEqual([]);
});
