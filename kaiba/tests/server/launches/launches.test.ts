import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Hono } from "hono";
import { KaibaDb } from "../../../server/db.ts";
import { createLaunches, type RunT3 } from "../../../server/launches/index.ts";
import { launchRoutes } from "../../../server/launches/route.ts";
import { createProjects } from "../../../server/projects/index.ts";
import { hostGuard, originGuard, writeGuard } from "../../../server/security.ts";
import { ExitError } from "../../../server/sessions/processes.ts";
import type { EpicState } from "../../../src/shared/contracts.ts";
import type { EpicLaunch, EpicLaunchesResponse, EpicLaunchResponse } from "../../../src/shared/projects.ts";
import { epicLaunchSchema, parse } from "../../../src/shared/schemas.ts";
import { GOLDEN, readJson } from "../../fixtures.ts";
import { makeCheckout, makeTempDir, makeUserdata, removeTempDirs, writeProjects } from "./helpers.ts";
import { until } from "../sessions/helpers.ts";

const HOST = "flux.example.ts.net";
const OPERATOR = "alice@example.com";
const DRAFT = "11111111-2222-4333-8444-555555555555";
const THREAD = "thread-42";
const golden = (await readJson(`${GOLDEN}/state.json`)) as EpicState;

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await removeTempDirs();
});

interface Call {
  args: readonly string[];
  input: string;
  cwd: string;
  signal: AbortSignal;
}

/** A `t3` that starts nothing. It answers with the next of `answers`, or with the thread. */
function fakeT3() {
  const calls: Call[] = [];
  const answers: (() => Promise<string>)[] = [];
  const run: RunT3 = (call) => {
    calls.push(call);
    return (answers.shift() ?? (async () => JSON.stringify({ threadId: `${THREAD}-${calls.length}`, runId: "r" })))();
  };
  return { calls, answers, run };
}

async function setup() {
  const home = await makeTempDir();
  const userdata = await makeUserdata(home);
  const folder = await makeCheckout(join(home, "app"), "git@github.com:example/app.git");
  writeProjects(userdata, [{ id: "app-1", title: "App", folder }]);
  const env = { PATH: "/usr/bin:/bin", HOME: home };
  const db = new KaibaDb(join(home, "kaiba.sqlite"));
  cleanups.push(() => db.close());
  const t3 = fakeT3();
  const projects = createProjects({ userdataDir: userdata, env });
  const launches = createLaunches({ db, projects, userdataDir: userdata, env, run: t3.run });
  cleanups.push(() => launches.stop());
  const app = new Hono();
  app.use(hostGuard(new Set(["127.0.0.1", HOST])), originGuard(), writeGuard([OPERATOR]));
  app.route("/", launchRoutes(launches));
  const request = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`http://127.0.0.1:3030${path}`, {
      method,
      headers: {
        Host: "127.0.0.1:3030",
        ...(method === "GET" ? {} : { Origin: "http://127.0.0.1:3030" }),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const start = (extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
    request(
      "POST",
      "/api/epic-launches",
      { draft_id: DRAFT, project_id: "app-1", name: "Offline mode", instructions: "Make the app work offline.", ...extra },
      headers,
    );
  const launchOf = async (response: Response | Promise<Response>) => ((await (await response).json()) as EpicLaunchResponse).launch;
  const list = async () => ((await (await request("GET", "/api/epic-launches")).json()) as EpicLaunchesResponse).launches;
  /** An epic whose orchestrator is this thread, as `epic-gate` records it. */
  const addEpic = (orchestratorUrl: string, epicId = "example-app-42") => {
    const state = { ...golden, epic_id: epicId, epic: { ...golden.epic, orchestrator_url: orchestratorUrl } };
    db.appendEpicEvents(join(home, epicId), state, [], { path: join(home, epicId, "state"), inode: 1, offset: 0, mtime_ms: 1 });
  };
  return { home, userdata, db, env, t3, projects, launches, request, start, launchOf, list, addEpic };
}

describe("starting an epic", () => {
  test("starts one thread with the title and the message on stdin", async () => {
    const { t3, start, launchOf, userdata } = await setup();
    const response = await start();
    expect(response.status).toBe(202);
    const launch = await launchOf(response);
    parse(epicLaunchSchema, launch);
    expect(launch).toEqual({
      draft_id: DRAFT,
      project_id: "app-1",
      name: "Offline mode",
      state: "starting",
      thread_id: `${THREAD}-1`,
      thread_url: `t3-thread://v2/env-1/${THREAD}-1`,
      epic_id: null,
      created_at: expect.any(String),
      error: null,
      retryable: false,
    });
    expect(t3.calls).toHaveLength(1);
    const [call] = t3.calls;
    expect(call?.args).toEqual([
      "thread", "start", "app-1", "-", "--title", "orchestrator: Offline mode", "--json", "--base-dir", join(userdata, ".."),
    ]);
    expect(call?.cwd).toBe(userdata);
    expect(call?.input).toBe(
      "[From the user, sent via Kaiba]\n" +
        "Use the kaiba skill to orchestrate an epic.\n\nEpic name: Offline mode\n\nInstructions:\nMake the app work offline.",
    );
  });

  test("never starts a second thread for a draft", async () => {
    const { t3, start, launchOf } = await setup();
    const slow = Promise.withResolvers<string>();
    t3.answers.push(() => slow.promise);
    const clicks = [start(), start(), start({ name: "Another name" })];
    await Bun.sleep(20);
    slow.resolve(JSON.stringify({ threadId: THREAD }));
    const launches = await Promise.all(clicks.map(launchOf));
    expect(launches.map(({ thread_id }) => thread_id)).toEqual([THREAD, THREAD, THREAD]);
    expect((await launchOf(start())).thread_id).toBe(THREAD);
    expect(t3.calls).toHaveLength(1);
  });

  test("a failed start keeps the reason, and the same draft can try again", async () => {
    const { t3, start, launchOf, list } = await setup();
    t3.answers.push(async () => {
      throw new ExitError(1, "The agent ended with code 1. No T3 Code project matches 'app-1'. token=sk-ant-api03-Ab3dEf6hIj9kLm2nOp5q");
    });
    const failed = await launchOf(start());
    expect(failed).toMatchObject({ state: "failed", thread_id: null, retryable: true });
    expect(failed.error).toContain("code 1");
    expect(failed.error).not.toContain("sk-ant");
    expect(await list()).toHaveLength(1);
    const retried = await launchOf(start({ instructions: "Again" }));
    expect(retried).toMatchObject({ state: "starting", thread_id: `${THREAD}-2`, error: null });
    expect(t3.calls).toHaveLength(2);
    expect(await list()).toHaveLength(1);
  });

  test("does not start again when T3 Code may already have a thread", async () => {
    for (const [name, answer] of Object.entries({
      "an answer without a thread": async (): Promise<string> => "done",
      "a thread ID that no T3 Code writes": async (): Promise<string> => JSON.stringify({ threadId: "--rm" }),
      "an end by a signal": async (): Promise<string> => {
        throw new ExitError(null, "The agent ended with code null.");
      },
      // `t3` also ends with an error after it has asked for the thread.
      ...Object.fromEntries(
        [
          [1, "Could not reach the T3 Code server at http://127.0.0.1:1."],
          [1, "The server sent an unexpected t3_thread_launch result. Update the t3 CLI to match the server."],
          [1, "The tool call failed."],
          [137, "Killed"],
        ].map(([code, said]) => [
          `${code}: ${said}`,
          async (): Promise<string> => {
            throw new ExitError(code as number, `The agent ended with code ${code}. ${said}`);
          },
        ]),
      ),
    })) {
      const { t3, start, launchOf } = await setup();
      t3.answers.push(answer);
      expect(await launchOf(start()), name).toMatchObject({ state: "failed", retryable: false });
      const again = await start();
      expect(again.status, name).toBe(409);
      expect(t3.calls, name).toHaveLength(1);
    }
  });

  test("can start again when `t3` ended before it asked for a thread", async () => {
    for (const [code, said] of [
      [1, "No running T3 Code server uses /home/x/.t3. Start T3 Code, then retry."],
      [1, "This T3 Code server has no t3_thread_launch tool. Update T3 Code, then retry."],
      [127, "T3 Code has moved or been removed. Open the app once to update this command."],
      [126, "Permission denied"],
    ] as const) {
      const { t3, start, launchOf } = await setup();
      t3.answers.push(async () => {
        throw new ExitError(code, `The agent ended with code ${code}. ${said}`);
      });
      expect(await launchOf(start()), said).toMatchObject({ state: "failed", retryable: true });
    }
  });

  test("an epic that the assistant drafted says so to its agent", async () => {
    const { t3, start, launchOf } = await setup();
    expect((await start({ drafted_by_assistant: "yes" })).status).toBe(400);
    expect(await launchOf(start({ drafted_by_assistant: true }))).toMatchObject({ state: "starting" });
    expect(t3.calls[0]?.input.split("\n")[0]).toBe("[From the user via Kaiba: drafted by the Kaiba assistant, confirmed by the user]");
  });

  test("a start that Kaiba did not see end is failed after a restart, and never starts again", async () => {
    const { db, projects, userdata, env, t3, launches, start } = await setup();
    t3.answers.push(() => new Promise(() => {}));
    void start();
    await until(() => t3.calls.length === 1, "the start");
    await launches.stop();
    const next = createLaunches({ db, projects, userdataDir: userdata, env, run: t3.run });
    cleanups.push(() => next.stop());
    expect(next.get(DRAFT)).toMatchObject({ state: "failed", retryable: false, error: expect.stringContaining("T3 Code") });
    const answer = await next.start({ draft_id: DRAFT, project_id: "app-1", name: "x", instructions: "y" });
    expect(answer).toMatchObject({ status: 409 });
    expect(t3.calls).toHaveLength(1);
  });

  test("stores nothing for a draft that never launched", async () => {
    const { t3, start, list, db } = await setup();
    const bad: Record<string, unknown>[] = [
      { draft_id: "short" },
      { draft_id: "../../../../etc/passwd" },
      { draft_id: 12 },
      { project_id: "-rf" },
      { project_id: "/home" },
      { project_id: ["app-1"] },
      { name: "" },
      { name: "x".repeat(121) },
      { name: "two\nlines" },
      { name: "hidden‮text" },
      { instructions: "" },
      { instructions: "x".repeat(8_001) },
      { instructions: "a\u0000b" },
    ];
    for (const extra of bad) expect((await start(extra)).status, JSON.stringify(extra)).toBe(400);
    expect((await start({ project_id: "unknown-1" })).status).toBe(404);
    expect(t3.calls).toEqual([]);
    expect(await list()).toEqual([]);
    expect(db.listLaunches()).toEqual([]);
  });

  test("keeps the line breaks of a form and a name of 120 characters", async () => {
    const { t3, start } = await setup();
    expect((await start({ name: "x".repeat(120), instructions: "one\r\ntwo\n\tthree" })).status).toBe(202);
    expect(t3.calls[0]?.input).toEndWith("Instructions:\none\ntwo\n\tthree");
  });

  test("only an operator can start, with the Origin of Kaiba", async () => {
    const { t3, start, request } = await setup();
    expect((await start({}, { Host: HOST, Origin: `https://${HOST}` })).status).toBe(403);
    expect((await start({}, { Host: HOST, Origin: `https://${HOST}`, "Tailscale-User-Login": "eve@example.com" })).status).toBe(403);
    expect((await start({}, { Origin: "https://evil.example.com" })).status).toBe(403);
    const form = await request("POST", "/api/epic-launches", { draft_id: DRAFT }, { "Content-Type": "text/plain" });
    expect(form.status).toBe(415);
    expect((await request("DELETE", `/api/epic-launches/${DRAFT}`, undefined, { Host: HOST, Origin: `https://${HOST}` })).status).toBe(403);
    expect(t3.calls).toEqual([]);
    const operator = await start({}, { Host: HOST, Origin: `https://${HOST}`, "Tailscale-User-Login": OPERATOR });
    expect(operator.status).toBe(202);
  });

  test("does not start too many at once", async () => {
    const { t3, start } = await setup();
    for (let n = 0; n < 3; n++) t3.answers.push(() => new Promise(() => {}));
    for (let n = 0; n < 3; n++) void start({ draft_id: `draft-000${n}` });
    await until(() => t3.calls.length === 3, "the three starts");
    expect((await start({ draft_id: "draft-0003" })).status).toBe(429);
    expect(t3.calls).toHaveLength(3);
  });

  test("cannot start without T3 Code, and stores nothing", async () => {
    const { db, env } = await setup();
    const off = createLaunches({ db, projects: createProjects({ userdataDir: null, env }), userdataDir: null, env });
    const answer = await off.start({ draft_id: DRAFT, project_id: "app-1", name: "x", instructions: "y" });
    expect(answer).toMatchObject({ status: 503 });
    expect(db.listLaunches()).toEqual([]);
  });
});

describe("the outcome of a launch", () => {
  test("is created once an epic has the thread as its orchestrator, and stays so", async () => {
    const { start, launchOf, list, addEpic, request } = await setup();
    await start();
    addEpic(`t3-thread://v2/env-1/${THREAD}-10`, "example-app-7");
    expect(await list()).toHaveLength(1);
    addEpic(`t3-thread://v2/env-1/${THREAD}-1`);
    expect(await list()).toEqual([]);
    const found = await launchOf(request("GET", `/api/epic-launches/${DRAFT}`));
    expect(found).toMatchObject({ state: "created", epic_id: "example-app-42" });
    // A new coordinator takes over.
    addEpic("t3-thread://v2/env-1/coordinator-2");
    expect(await list()).toEqual([]);
    expect((await launchOf(request("GET", `/api/epic-launches/${DRAFT}`))).epic_id).toBe("example-app-42");
    const again = await start();
    expect(again.status).toBe(200);
  });

  test("also with an encoded thread ID", async () => {
    const { t3, start, list, addEpic } = await setup();
    t3.answers.push(async () => JSON.stringify({ threadId: "thread:delegated:a1" }));
    await start();
    addEpic("t3-thread://v2/env-1/thread%3Adelegated%3Aa1");
    expect(await list()).toEqual([]);
  });

  test("lists the oldest first, and forgets one on request without touching its thread", async () => {
    const { t3, start, list, request } = await setup();
    await start({ draft_id: "draft-0001", name: "First" });
    await start({ draft_id: "draft-0002", name: "Second" });
    expect((await list()).map(({ name }: EpicLaunch) => name)).toEqual(["First", "Second"]);
    expect((await request("DELETE", "/api/epic-launches/draft-0001")).status).toBe(204);
    expect((await request("DELETE", "/api/epic-launches/draft-0001")).status).toBe(404);
    expect((await request("GET", "/api/epic-launches/draft-0001")).status).toBe(404);
    expect((await list()).map(({ name }: EpicLaunch) => name)).toEqual(["Second"]);
    expect(t3.calls).toHaveLength(2);
  });

  test("cannot be forgotten while it starts", async () => {
    const { t3, start, request } = await setup();
    t3.answers.push(() => new Promise(() => {}));
    void start();
    await Bun.sleep(20);
    expect((await request("DELETE", `/api/epic-launches/${DRAFT}`)).status).toBe(409);
  });
});
