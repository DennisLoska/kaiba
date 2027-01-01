import { expect, test } from "bun:test";
import { createActionApi, nextLook, nextProblem, parseAction } from "../../../src/client/chat/actions.ts";
import type { ActionState, ActionView } from "../../../src/shared/ai.ts";

const ID = "0123456789abcdef".repeat(2);
const ACTION: ActionView = {
  id: ID,
  kind: "oneshot",
  repo: "example/app",
  folder: "/home/alice/app",
  goal: "Add a CSV export",
  state: "pending",
  expiresAt: "2026-01-05T10:10:00.000Z",
};

test("only a whole action becomes a card", () => {
  expect(parseAction(ACTION)).toEqual(ACTION);
  expect(parseAction({ ...ACTION, state: "running", sessionId: "s", error: "e", extra: 1 })).toEqual({
    ...ACTION,
    state: "running",
    sessionId: "s",
    error: "e",
  });
  for (const broken of [
    null,
    "x",
    { ...ACTION, id: "../confirm" },
    { ...ACTION, kind: "rm" },
    { ...ACTION, state: "done" },
    { ...ACTION, goal: { toString: 1 } },
    { ...ACTION, folder: undefined },
    { ...ACTION, expiresAt: "soon" },
  ]) {
    expect(parseAction(broken)).toBeNull();
  }
});

test("a click sends an empty body to the ID of the card", async () => {
  const calls: unknown[] = [];
  const api = createActionApi(async (url, init) => {
    calls.push([url, init?.method ?? "GET", init?.body ?? null]);
    return Response.json({ ...ACTION, state: "running" });
  });
  expect(await api.confirm(ID)).toEqual({ ok: true, action: { ...ACTION, state: "running" } });
  await api.dismiss(ID);
  await api.read(ID);
  expect(calls).toEqual([
    [`/api/ai/actions/${ID}/confirm`, "POST", "{}"],
    [`/api/ai/actions/${ID}/dismiss`, "POST", "{}"],
    [`/api/ai/actions/${ID}`, "GET", null],
  ]);
});

test("a refusal keeps its status and its reason", async () => {
  const api = createActionApi(async () => Response.json({ error: "Kaiba already has 3 active runs" }, { status: 429 }));
  expect(await api.confirm(ID)).toEqual({ ok: false, status: 429, error: "Kaiba already has 3 active runs" });
  const offline = createActionApi(() => Promise.reject(new TypeError("Failed to fetch")));
  expect(await offline.confirm(ID)).toEqual({ ok: false, status: 0, error: "Kaiba does not answer" });
  const broken = createActionApi(async () => Response.json({}));
  expect(await broken.read(ID)).toMatchObject({ ok: false });
});

test("a card looks again while a run is active, and when a proposal ends", () => {
  const now = Date.parse(ACTION.expiresAt) - 60_000;
  const look = (state: ActionState, at = now) => nextLook({ ...ACTION, state }, at);
  expect(look("starting")).toBe(3_000);
  expect(look("running")).toBe(3_000);
  expect(look("pending")).toBe(63_000);
  // The clock of a phone can be ahead of that of the server.
  expect(look("pending", now + 120_000)).toBe(3_000);
  for (const state of ["finished", "failed", "ended", "dismissed", "expired"] as const) {
    expect(look(state)).toBeUndefined();
  }
});

test("a good answer ends a problem, but not the reason of a refusal", () => {
  const good = (state: ActionState) => ({ ok: true, action: { ...ACTION, state } }) as const;
  const failed = (status: number) => ({ ok: false, status, error: `Status ${status}` }) as const;
  for (const status of [0, 403, 503]) {
    expect(nextProblem(undefined, failed(status))).toEqual(failed(status));
    expect(nextProblem(failed(status), good("running"))).toBeUndefined();
    expect(nextProblem(failed(status), good("finished"))).toBeUndefined();
    // The click did nothing, so the card that still waits for one says so.
    expect(nextProblem(failed(status), good("pending"))).toEqual(failed(status));
  }
  for (const status of [409, 429]) {
    expect(nextProblem(failed(status), good("running"))).toEqual(failed(status));
    expect(nextProblem(failed(status), good("expired"))).toEqual(failed(status));
  }
  // The card says by itself that Kaiba no longer knows the run.
  expect(nextProblem(undefined, failed(404))).toBeUndefined();
  expect(nextProblem(failed(429), failed(0))).toEqual(failed(0));
});
