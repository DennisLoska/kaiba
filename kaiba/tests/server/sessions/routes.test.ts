import { afterEach, describe, expect, test } from "bun:test";
import { withOrigin } from "../../../src/shared/origin.ts";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadConfig } from "../../../server/config.ts";
import { startServer } from "../../../server/main.ts";
import { SendError } from "../../../server/sessions/adapter.ts";
import type { CliCall, RunCli } from "../../../server/sessions/processes.ts";
import { createSessionService } from "../../../server/sessions/service.ts";
import type {
  AgentSession,
  NodeSessionsResponse,
  SendMessageResponse,
  SessionStreamEvents,
} from "../../../src/shared/sessions.ts";
import { GOLDEN } from "../../fixtures.ts";
import {
  appendLine,
  claudeAssistant,
  claudeUser,
  codexItem,
  makeHost,
  makeTempDir,
  until,
  uuid,
  writeLines,
} from "./helpers.ts";

const EPIC = "example-app-42";
const PROMPT = "Implement issue #43 of epic #42";
const SECRET = ["sk-", "ant-api03-", "Ab3dEf6hIj9kLm2nOp5q"].join("");
const NODE_SESSIONS = `/api/epics/${EPIC}/nodes/issue:43/sessions`;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** The real server over a home folder with one Claude Code and one Codex session of issue 43. */
async function start(env: Record<string, string> = {}, run?: RunCli) {
  const home = await makeTempDir();
  const host = await makeHost(home);
  const repo = join(home, "repo");
  await mkdir(repo);
  const claude = join(home, ".claude", "projects", "-repo", `${uuid(1)}.jsonl`);
  await writeLines(claude, [
    { type: "custom-title", customTitle: `Store with ${SECRET}` },
    claudeUser(`${PROMPT}. The key is ${SECRET}`, { cwd: repo }),
    claudeAssistant(
      { type: "text", text: "DB_PASSWORD=hunter2 is set" },
      { type: "tool_use", name: "Bash", input: { command: `curl -H "x-api-key: ${SECRET}"` } },
    ),
  ]);
  await mkdir(join(home, ".claude", "sessions"));
  await writeLines(
    join(home, ".codex/sessions/2026/01/05", `rollout-2026-01-05T10-00-00-${uuid(2)}.jsonl`),
    [
      { type: "session_meta", payload: { id: uuid(2), cwd: join(home, "removed") } },
      codexItem({ type: "UserMessage", content: [{ type: "text", text: PROMPT }] }),
    ],
  );

  const epicDir = join(home, "epic");
  await cp(GOLDEN, epicDir, { recursive: true });
  const registry = join(home, "world", "registry");
  await writeLines(join(registry, `${EPIC}.json`), [
    { v: 1, epic_id: EPIC, dir: epicDir, repo: "example/app", registered_at: "2026-01-05T10:00:00.000Z" },
  ]);
  const config = loadConfig({
    HOME: home,
    PATH: host.bin,
    KAIBA_PORT: "0",
    KAIBA_AGENT_WORLD_DIR: join(home, "world"),
    KAIBA_DIST_DIR: join(home, "dist"),
    KAIBA_DRM_DIR: join(home, "drm"),
    KAIBA_PROC_DIR: host.options.procDir,
    KAIBA_QUOTA_LEDGERS: "",
    KAIBA_TAILNET_HOST: "flux.example.ts.net",
    ...env,
  });
  const server = startServer({
    config,
    startIngestor: false,
    createSessions: (given, db) =>
      createSessionService(given, db, { run: run ?? host.options.run, delivery: { retryMs: 20 } }),
  });
  cleanups.push(() => server.stop());
  await server.ingestor.pollOnce();

  const list = async (): Promise<AgentSession[]> =>
    ((await (await fetch(server.url + NODE_SESSIONS)).json()) as NodeSessionsResponse).sessions;
  const post = (id: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${server.url}/api/sessions/${id}/messages`, {
      method: "POST",
      headers: { Origin: server.url, "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const interrupt = (id: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${server.url}/api/sessions/${id}/interrupt`, {
      method: "POST",
      headers: { Origin: server.url, "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { home, host, repo, claude, server, url: server.url, list, post, interrupt };
}

/** A turn that runs until it is stopped, and the next turn, which ends at once. */
function stoppableTurns() {
  const calls: CliCall[] = [];
  const run: RunCli = (call) => {
    calls.push(call);
    if (calls.length > 1) return Promise.resolve();
    return new Promise((_resolve, reject) => {
      call.signal.addEventListener(
        "abort",
        () => reject(new SendError("Kaiba stopped before the turn ended")),
        { once: true },
      );
    });
  };
  return { calls, run };
}

/** Collects the events of a stream in the background. */
function follow(url: string) {
  const abort = new AbortController();
  cleanups.unshift(async () => abort.abort());
  const events: { [K in keyof SessionStreamEvents]: { event: K; data: SessionStreamEvents[K] } }[keyof SessionStreamEvents][] = [];
  const received = { text: "", done: false };
  const read = async () => {
    const response = await fetch(url, { signal: abort.signal });
    if (!response.body) return;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      received.text += chunk;
      const frames = received.text.split("\n\n").slice(0, -1);
      events.length = 0;
      for (const frame of frames) {
        const [, event, data] = /^event: (.*)\ndata: (.*)$/.exec(frame) ?? [];
        if (event && data) events.push({ event, data: JSON.parse(data) } as (typeof events)[number]);
      }
    }
  };
  void read().catch(() => {}).finally(() => {
    received.done = true;
  });
  const entries = () =>
    events.flatMap((item) => (item.event === "session.entries" ? item.data.entries : []));
  const state = () => events.findLast((item) => item.event === "session.state")?.data;
  return { received, events, entries, state };
}

test("a session shows the images of its checkout, as soon as the page has listed it", async () => {
  const { list, url, repo, home } = await start();
  await mkdir(join(repo, ".git"));
  await writeFile(join(repo, "shot.png"), "a picture");
  await writeFile(join(home, "other.png"), "another one");
  const fileOf = (id: string, path: string) => fetch(`${url}/api/sessions/${id}/file?path=${encodeURIComponent(path)}`);
  const claude = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
  const shown = await fileOf(claude, join(repo, "shot.png"));
  expect([shown.status, shown.headers.get("Content-Type"), await shown.text()]).toEqual([200, "image/png", "a picture"]);
  expect((await fileOf(claude, join(home, "other.png"))).status).toBe(404);
  expect((await fileOf("0".repeat(32), join(repo, "shot.png"))).status).toBe(404);
});

describe("sessions of a node", () => {
  test("lists opaque sessions without a path, native ID or secret", async () => {
    const { list, url, home } = await start();
    const sessions = await list();
    expect(sessions).toHaveLength(2);
    expect(sessions.find(({ provider }) => provider === "claudeAgent")).toMatchObject({
      id: expect.stringMatching(/^[0-9a-f]{32}$/),
      title: "Store with [redacted]",
      matchType: "mention",
      sendMode: "when-idle",
    });
    expect(sessions.find(({ provider }) => provider === "codex")).toMatchObject({
      sendMode: "unsupported",
      sendReason: "The folder of this session no longer exists",
    });
    const text = await (await fetch(url + NODE_SESSIONS)).text();
    for (const hidden of [home, uuid(1), uuid(2), SECRET, "Implement"]) expect(text).not.toContain(hidden);
  });

  test("answers 404 for unknown nodes, epics and sessions, also with a path as the ID", async () => {
    const { url, list } = await start();
    await list();
    for (const path of [
      `/api/epics/${EPIC}/nodes/issue:999/sessions`,
      `/api/epics/${EPIC}/nodes/__proto__/sessions`,
      "/api/epics/missing/nodes/issue:43/sessions",
      `/api/sessions/${"0".repeat(32)}/stream`,
      `/api/sessions/${uuid(1)}/stream`,
      "/api/sessions/..%2F..%2F.ssh%2Fid_ed25519/stream",
      "/api/sessions/%2Fetc%2Fpasswd/stream",
      "/api/sessions/..%2f.env/stream",
    ]) {
      expect((await fetch(url + path)).status, path).toBe(404);
    }
  });

  test("a symlink in a session folder does not reach the page", async () => {
    const { home, list } = await start();
    const outside = join(home, "outside");
    await writeLines(join(outside, `${uuid(8)}.jsonl`), [claudeUser(PROMPT, { cwd: home })]);
    const projects = join(home, ".claude", "projects");
    await symlink(outside, join(projects, "linked"));
    await symlink(join(outside, `${uuid(8)}.jsonl`), join(projects, "-repo", `${uuid(9)}.jsonl`));
    expect(await list()).toHaveLength(2);
  });
});

describe("session stream", () => {
  test("sends redacted entries, new lines and the state", async () => {
    const { list, url, claude, home } = await start();
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id;
    const stream = follow(`${url}/api/sessions/${id}/stream`);
    await until(() => stream.state() !== undefined, "the first state");
    expect(stream.events[0]).toMatchObject({ event: "session.entries", data: { reset: true } });
    expect(stream.entries().map(({ role, text }) => [role, text])).toEqual([
      ["user", `${PROMPT}. The key is [redacted]`],
      ["assistant", "DB_PASSWORD=[redacted] is set"],
      ["tool", expect.stringContaining("Bash: curl")],
    ]);
    expect(stream.state()).toMatchObject({ held: false, sendMode: "when-idle", deliveries: [] });

    await appendLine(claude, claudeUser("One more"));
    await until(() => stream.entries().length === 4, "the new entry");
    expect(stream.entries().at(-1)?.text).toBe("One more");
    for (const hidden of [SECRET, "hunter2", home]) expect(stream.received.text).not.toContain(hidden);
  });

  test("answers HEAD, and ends when the session is gone", async () => {
    const { list, url, claude } = await start();
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id;
    const path = `${url}/api/sessions/${id}/stream`;
    const head = await fetch(path, { method: "HEAD" });
    expect([head.status, head.headers.get("Content-Type")]).toEqual([
      200,
      "text/event-stream; charset=utf-8",
    ]);
    const stream = follow(path);
    await until(() => stream.events.length > 0, "the first event");
    await Bun.file(claude).delete();
    await until(() => stream.received.done, "the end of the stream");
  });
});

describe("sending a message", () => {
  test("queues while a process holds the session, then resumes it", async () => {
    const { list, post, url, host, home, repo } = await start();
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    await writeFile(
      join(home, ".claude", "sessions", "77.json"),
      JSON.stringify({ sessionId: uuid(1), procStart: "500" }),
    );
    await host.startProcess(77, "500");
    const stream = follow(`${url}/api/sessions/${id}/stream`);

    const response = await post(id, { text: "--help; $(id)" });
    expect(response.status).toBe(202);
    const { delivery } = (await response.json()) as SendMessageResponse;
    expect(delivery).toMatchObject({ status: "queued", error: null });
    await until(() => stream.state()?.deliveries[0]?.status === "queued", "the queued message");
    expect(stream.state()?.held).toBe(true);
    expect(host.calls).toEqual([]);

    await Bun.file(join(home, ".claude", "sessions", "77.json")).delete();
    await until(() => stream.state()?.deliveries[0]?.status === "delivered", "the delivery");
    expect(host.calls).toMatchObject([
      { args: expect.arrayContaining(["--resume", uuid(1)]), cwd: repo, input: withOrigin("user", "--help; $(id)") },
    ]);
  });

  test("rejects a bad body and a session that takes no messages", async () => {
    const { list, post, host } = await start();
    const sessions = await list();
    const id = sessions.find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    for (const body of ["", "{", "null", "[]", '"text"', {}, { text: 1 }, { text: " " }, { text: "a\0b" }, { text: "x".repeat(8_001) }]) {
      expect((await post(id, body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    // The longest message still fits when JSON needs six bytes for each character.
    expect((await post(id, `{"text":"${"\\u4e2d".repeat(8_000)}"}`)).status).toBe(202);
    expect((await post(id, { text: "x".repeat(70_000) })).status).toBe(413);
    expect((await post("0".repeat(32), { text: "hi" })).status).toBe(404);
    const codex = sessions.find(({ provider }) => provider === "codex")?.id ?? "";
    expect((await post(codex, { text: "hi" })).status).toBe(409);
    expect(host.calls.length).toBeLessThanOrEqual(1);
  });

  test("needs an Origin, and over Tailscale a listed operator", async () => {
    const { list, post, url, host } = await start({ KAIBA_OPERATORS: "alice@example.com" });
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    const path = `${url}/api/sessions/${id}/messages`;
    const noOrigin = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"text":"hi"}',
    });
    expect(noOrigin.status).toBe(403);
    expect((await post(id, { text: "hi" }, { Origin: "https://evil.example" })).status).toBe(403);
    const remote = { "X-Forwarded-For": "100.64.0.2" };
    expect((await post(id, { text: "hi" }, remote)).status).toBe(403);
    const as = (login: string) => ({ ...remote, "Tailscale-User-Login": login });
    expect((await post(id, { text: "hi" }, as("mallory@example.com"))).status).toBe(403);
    expect(host.calls).toEqual([]);
    expect((await post(id, { text: "hi" }, as("alice@example.com"))).status).toBe(202);
    await until(() => host.calls.length === 1, "the message of the operator");
  });
});

describe("stopping a turn", () => {
  const holdClaude = (home: string, host: { startProcess(pid: number, start: string): Promise<void> }) =>
    writeFile(join(home, ".claude", "sessions", "77.json"), JSON.stringify({ sessionId: uuid(1), procStart: "500" })).then(
      () => host.startProcess(77, "500"),
    );

  test("lists whether a process holds each session", async () => {
    const { list, home, host } = await start();
    const claudeSession = async () => (await list()).find(({ provider }) => provider === "claudeAgent");
    expect((await claudeSession())?.held).toBe(false);
    await holdClaude(home, host);
    expect((await claudeSession())?.held).toBe(true);
  });

  test("a stop of a queued message answers 202, and of the same message again 409", async () => {
    const { list, post, interrupt, home, host } = await start();
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    await holdClaude(home, host);
    const { delivery } = (await (await post(id, { text: "one" })).json()) as SendMessageResponse;
    const response = await interrupt(id, { deliveryId: delivery.id });
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ delivery: { id: delivery.id, status: "stopped" } });
    const again = await interrupt(id, { deliveryId: delivery.id });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "This turn has already ended." });
    expect(host.calls).toEqual([]);
  });

  test("a stop ends the turn that sends, and the next message runs", async () => {
    const turns = stoppableTurns();
    const { list, post, interrupt, url } = await start({}, turns.run);
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    const stream = follow(`${url}/api/sessions/${id}/stream`);
    const { delivery } = (await (await post(id, { text: "one" })).json()) as SendMessageResponse;
    await until(() => stream.state()?.deliveries[0]?.status === "sending", "the turn");
    expect(stream.state()?.interrupt).toEqual({ deliveryId: delivery.id, reason: null });
    expect((await interrupt(id, { deliveryId: delivery.id })).status).toBe(202);
    await until(() => stream.state()?.deliveries[0]?.status === "stopped", "the stop");
    expect((await post(id, { text: "two" })).status).toBe(202);
    await until(() => turns.calls.length === 2, "the next turn");
    expect(turns.calls.map(({ input }) => input)).toEqual(["one", "two"].map((text) => withOrigin("user", text)));
  });

  test("rejects a bad body, an unknown session and a request without an Origin", async () => {
    const { list, interrupt, url } = await start();
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    for (const body of ["", "{", "null", {}, { deliveryId: 1 }, { deliveryId: "" }]) {
      expect((await interrupt(id, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect((await interrupt("0".repeat(32), { deliveryId: "x" })).status).toBe(404);
    const noOrigin = await fetch(`${url}/api/sessions/${id}/interrupt`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: '{"deliveryId":"x"}',
    });
    expect(noOrigin.status).toBe(403);
  });

  test("says why nothing can be stopped, and that another program runs the session", async () => {
    const { list, home, host, url } = await start();
    const id = (await list()).find(({ provider }) => provider === "claudeAgent")?.id ?? "";
    const idle = follow(`${url}/api/sessions/${id}/stream`);
    await until(() => idle.state() !== undefined, "the first state");
    expect(idle.state()?.interrupt).toEqual({ deliveryId: null, reason: "No turn from Kaiba is running" });
    await holdClaude(home, host);
    const held = follow(`${url}/api/sessions/${id}/stream`);
    await until(() => held.state()?.held === true, "the held state");
    expect(held.state()?.interrupt).toEqual({
      deliveryId: null,
      reason: "Another program runs this session. Stop it there.",
    });
  });
});
