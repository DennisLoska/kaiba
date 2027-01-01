import { expect, test } from "bun:test";
import { actionStatus, actionTitle, changeAutopilot, createAutopilotClient, loadAutopilot } from "../../../src/client/settings/autopilot.ts";
import { type AutopilotAction, type AutopilotView, DEFAULT_AUTOPILOT } from "../../../src/shared/autopilot.ts";

const view: AutopilotView = { settings: { ...DEFAULT_AUTOPILOT, limit_minutes: 90 }, paused_reason: null, actions: [] };

test("a change goes by what the server has now, and sends nothing else", async () => {
  const calls: [string, RequestInit | undefined][] = [];
  const answer = await changeAutopilot(
    ({ limit_minutes }) => ({ limit_minutes: limit_minutes + 1 }),
    async (url, init) => {
      calls.push([url, init]);
      return Response.json(view);
    },
  );
  expect(answer).toEqual(view);
  expect(calls.map(([url]) => url)).toEqual(["/api/autopilot", "/api/autopilot/settings"]);
  expect(calls[1]?.[1]).toMatchObject({ method: "PUT", headers: { "Content-Type": "application/json" } });
  expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({ limit_minutes: 91 });
});

/** A server whose answers wait for `release`. */
function slowServer() {
  let settings = view.settings;
  const calls: string[] = [];
  const open: (() => void)[] = [];
  const fetcher = async (_url: string, init?: RequestInit) => {
    calls.push(init?.method === "PUT" ? String(init.body) : "GET");
    // It answers with what was true when the request came.
    if (init?.method === "PUT") settings = { ...settings, ...JSON.parse(String(init.body)) };
    const answer = Response.json({ ...view, settings });
    await new Promise<void>((resolve) => open.push(resolve));
    return answer;
  };
  const release = async () => {
    open.shift()?.();
    await Bun.sleep(1);
  };
  return { fetcher, calls, release, settings: () => settings };
}

test("two quick changes both count, in the order of the clicks", async () => {
  const { fetcher, calls, release, settings } = slowServer();
  const client = createAutopilotClient(fetcher);
  const both = Promise.all([client.change(() => ({ dry_run: true })), client.change(() => ({ enabled: true }))]);
  await Bun.sleep(1);
  for (let n = 0; n < 4; n += 1) await release();
  expect((await both)[1].settings).toMatchObject({ dry_run: true, enabled: true });
  expect(calls).toEqual(["GET", '{"dry_run":true}', "GET", '{"enabled":true}']);
  expect(settings()).toMatchObject({ dry_run: true, enabled: true });
});

test("a failed change does not stop the next one", async () => {
  let isBroken = true;
  const client = createAutopilotClient(async () => Response.json(view, { status: isBroken ? 500 : 200 }));
  await expect(client.change(() => ({ enabled: true }))).rejects.toThrow("status 500");
  isBroken = false;
  expect(await client.change(() => ({ enabled: false }))).toEqual(view);
});

test("a load from before a change does not bring back the old settings", async () => {
  let isFirst = true;
  let answerLoad = () => {};
  const on = { ...view, settings: { ...view.settings, enabled: true } };
  const client = createAutopilotClient(async (_url, init) => {
    if (isFirst) {
      isFirst = false;
      await new Promise<void>((resolve) => {
        answerLoad = resolve;
      });
      return Response.json(view);
    }
    return Response.json(init?.method === "PUT" ? on : view);
  });
  const loaded = client.load();
  await client.change(() => ({ enabled: true }));
  answerLoad();
  expect(await loaded).toEqual(on);
  // The next one is newer than the change.
  expect(await client.load()).toEqual(view);
});

test("somebody without access gets nothing, and an error keeps its words", async () => {
  for (const status of [401, 403]) expect(await loadAutopilot(async () => Response.json({ error: "No" }, { status }))).toBeNull();
  await expect(loadAutopilot(async () => Response.json({ error: "It is broken" }, { status: 500 }))).rejects.toThrow("It is broken");
  await expect(loadAutopilot(async () => new Response("", { status: 502 }))).rejects.toThrow("status 502");
});

test("an action in words", () => {
  const action = { kind: "alert", status: "sent", node: null, step: 3 } as AutopilotAction;
  expect([actionTitle(action), actionStatus(action)]).toEqual(["Needs you: the coordinator", "Alert"]);
  const dry = { ...action, kind: "answer", status: "dry_run", node: "issue:43" } as const;
  expect([actionTitle(dry), actionStatus(dry)]).toEqual(["Answered the question of issue:43", "Dry run"]);
});
