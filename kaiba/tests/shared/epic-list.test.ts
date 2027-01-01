import { expect, test } from "bun:test";
import type { EpicNode, EpicState, Hazard } from "../../src/shared/contracts.ts";
import { currentHazards, eventHealth, toListItem } from "../../src/shared/epic-list.ts";
import { NO_WAITS } from "../../src/shared/waits.ts";
import { GOLDEN, readJson, readJsonl } from "../fixtures.ts";

const state = (await readJson(`${GOLDEN}/state.json`)) as EpicState;
const lines = (await readJsonl(`${GOLDEN}/hazards.jsonl`)) as Hazard[];

test("the last line of a hazard wins", () => {
  expect(currentHazards(lines).map(({ status }) => status)).toEqual(["resolved", "resolved"]);
  expect(currentHazards(lines.slice(0, 3)).map(({ status }) => status)).toEqual([
    "resolved",
    "open",
  ]);
});

test("the health counts no phase and no skipped node", () => {
  const node = (type: EpicNode["type"], status: EpicNode["status"]): EpicNode => ({ type, status, label: "x" });
  const nodes = {
    "phase:execution": node("phase", "running"),
    "issue:1": node("issue", "running"),
    "issue:2": node("issue", "merged"),
    "scout:1": node("scout", "passed"),
    "issue:3": node("issue", "blocked"),
    "issue:4": node("issue", "skipped"),
  };
  const health = (status: EpicState["epic"]["status"]) => eventHealth({ epic: { ...state.epic, status }, nodes });
  expect(health("active")).toEqual({ state: "running", done: 2, total: 4, running: 1, blockers: [] });
  expect((["planned", "blocked", "closed", "failed"] as const).map((status) => health(status).state)).toEqual([
    "planned",
    "blocked",
    "done",
    "failed",
  ]);
});

test("the list item counts nodes, PRs and open hazards", () => {
  expect(toListItem(state, currentHazards(lines.slice(0, 3)), true)).toEqual({
    epic_id: "example-app-42",
    repo: "example/app",
    title: "Offline mode for the example app",
    status: "closed",
    phase: "closeout",
    provenance: "live",
    started_at: "2026-01-05T09:00:00.137Z",
    updated_at: state.updated_at,
    closed_at: state.updated_at,
    last_seq: 80,
    nodes: {
      pending: 0,
      running: 0,
      waiting: 0,
      passed: 9,
      merged: 4,
      failed: 0,
      blocked: 0,
      skipped: 1,
    },
    prs: { open: 0, merged: 4, closed: 0 },
    open_hazards: 1,
    has_summary: true,
    waits: NO_WAITS,
    health: { state: "done", done: 10, total: 10, running: 0, blockers: [] },
    orchestrator_url: null,
    icon_url: null,
  });
  const waits = { warning: 1, stuck: 2, quiet_since: "2026-01-05T10:00:00.000Z" };
  expect(toListItem(state, [], false, { waits }).waits).toEqual(waits);
});
