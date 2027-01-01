import { expect, test } from "bun:test";
import { actionStatus, actionTitle, changeAutopilot, loadAutopilot } from "../../../src/client/settings/autopilot.ts";
import { type AutopilotAction, type AutopilotView, DEFAULT_AUTOPILOT } from "../../../src/shared/autopilot.ts";

const view: AutopilotView = { settings: { ...DEFAULT_AUTOPILOT, limit_minutes: 90 }, paused_reason: null, actions: [] };

test("a change goes by what the server has now, and sends all settings", async () => {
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
  expect(JSON.parse(String(calls[1]?.[1]?.body))).toEqual({ ...view.settings, limit_minutes: 91 });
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
