import { afterAll, beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import {
  MATCH_TYPES,
  type NodeSessionsResponse,
  SEND_MODES,
  SESSION_ID_PATTERN,
  SESSION_PROVIDERS,
} from "../../../src/shared/sessions.ts";
import { until } from "./helpers.ts";

let server: Bun.Subprocess;
let url = "";

beforeAll(async () => {
  const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  url = `http://127.0.0.1:${free.port}`;
  await free.stop(true);
  server = Bun.spawn([process.execPath, "e2e/fixture-server.ts", new URL(url).port], {
    cwd: join(import.meta.dirname, "../../.."),
    stdout: "ignore",
    stderr: "inherit",
  });
  await until(() => fetch(`${url}/api/health`).then(({ ok }) => ok, () => false), "the fixture server");
});

afterAll(async () => {
  server.kill();
  await server.exited;
});

const sessionsOf = async (node: string) =>
  (await (await fetch(`${url}/api/epics/example-app-42/nodes/${node}/sessions`)).json()) as NodeSessionsResponse;

test("the fixture sessions follow the shared types and cover every send mode", async () => {
  const sessions = (await Promise.all(["issue:43", "issue:44"].map(sessionsOf))).flatMap(
    (answer) => answer.sessions,
  );
  for (const session of sessions) {
    expect(session.id).toMatch(SESSION_ID_PATTERN);
    expect(SESSION_PROVIDERS).toContain(session.provider);
    expect(MATCH_TYPES).toContain(session.matchType);
    expect(Date.parse(session.updatedAt)).toBeGreaterThan(0);
  }
  expect(new Set(sessions.map(({ sendMode }) => sendMode))).toEqual(new Set(SEND_MODES));
  expect(await sessionsOf("issue:45")).toEqual({ sessions: [] });
});

test("every session says whether a process holds it, and the first state has an interrupt", async () => {
  const sessions = (await Promise.all(["issue:43", "issue:44"].map(sessionsOf))).flatMap(
    (answer) => answer.sessions,
  );
  for (const session of sessions) expect([true, false, null]).toContain(session.held);

  const [session] = (await sessionsOf("issue:43")).sessions;
  const abort = new AbortController();
  const response = await fetch(`${url}/api/sessions/${session?.id}/stream`, { signal: abort.signal });
  let text = "";
  void (async () => {
    for await (const chunk of response.body?.pipeThrough(new TextDecoderStream()) ?? []) text += chunk;
  })().catch(() => {});
  // Only complete frames, so a frame that is still arriving is not read.
  const frames = () => text.split("\n\n").slice(0, -1);
  await until(() => frames().some((frame) => frame.startsWith("event: session.state")), "the first state");
  const frame = frames().find((item) => item.startsWith("event: session.state")) ?? "";
  const state = JSON.parse(frame.split("\n")[1]?.replace(/^data: /, "") ?? "{}");
  expect(state.interrupt).toEqual({ deliveryId: null, reason: "No turn from Kaiba is running" });
  abort.abort();
});

test("a message reaches the open stream, and needs an Origin", async () => {
  const [session] = (await sessionsOf("issue:43")).sessions;
  const abort = new AbortController();
  const response = await fetch(`${url}/api/sessions/${session?.id}/stream`, { signal: abort.signal });
  let text = "";
  void (async () => {
    for await (const chunk of response.body?.pipeThrough(new TextDecoderStream()) ?? []) text += chunk;
  })().catch(() => {});
  await until(() => text.includes("event: session.state"), "the first state");
  const post = (headers: Record<string, string>) =>
    fetch(`${url}/api/sessions/${session?.id}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ text: "Hello" }),
    });
  expect((await post({})).status).toBe(403);
  expect((await post({ Origin: url })).status).toBe(202);
  await until(() => text.includes('"status":"delivered"'), "the delivery");
  expect(text).toContain('"text":"Hello"');
  abort.abort();
});
