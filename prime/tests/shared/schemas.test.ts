import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import {
  EVENT_KINDS,
  type EpicEvent,
  type ExecutiveSummary,
  type Handoff,
  TERMINAL_NODE_STATUSES,
} from "../../src/shared/contracts.ts";
import {
  epicEventSchema,
  epicStateSchema,
  executiveSummarySchema,
  handoffSchema,
  hazardSchema,
  parse,
  worldSnapshotSchema,
} from "../../src/shared/schemas.ts";
import { FIXTURES, GOLDEN, readJson, readJsonl } from "../fixtures.ts";

const events = (await readJsonl(`${GOLDEN}/events.jsonl`)).map((line) =>
  parse(epicEventSchema, line),
);
const state = parse(epicStateSchema, await readJson(`${GOLDEN}/state.json`));

function event(changes: Record<string, unknown>): unknown {
  return { ...events[0], ...changes };
}

describe("the golden epic", () => {
  test("has valid events with gapless seq and ordered time", () => {
    expect(events.map(({ seq }) => seq)).toEqual(events.map((_, index) => index + 1));
    const times = events.map(({ ts }) => ts);
    expect(times).toEqual([...times].sort());
    expect(new Set(events.map(({ id }) => id)).size).toBe(events.length);
  });

  test("contains every event kind", () => {
    const kinds = new Set(events.map(({ kind }) => kind));
    expect(EVENT_KINDS.filter((kind) => !kinds.has(kind))).toEqual([]);
  });

  test("backfills only before the first live event", () => {
    const live = events.findIndex(({ provenance }) => provenance === "live");
    expect(live).toBeGreaterThan(0);
    expect(events.slice(live).every(({ provenance }) => provenance === "live")).toBe(true);
  });

  test("closes every paired event", () => {
    const open = new Set<string>();
    const key = (event: EpicEvent, kind: string) => `${kind} ${event.node ?? event.target}`;
    for (const event of events) {
      const [kind = "", edge] = event.kind.split(".");
      if (edge === "started" && kind !== "epic") open.add(key(event, kind));
      if (edge === "finished" && kind !== "child") expect(open.delete(key(event, kind))).toBe(true);
    }
    expect([...open]).toEqual([]);
  });

  test("is closed, with only terminal nodes and known edge ends", () => {
    expect(state.epic.status).toBe("closed");
    for (const { status } of Object.values(state.nodes)) {
      expect(TERMINAL_NODE_STATUSES).toContain(status);
    }
    for (const id of Object.keys(state.edges)) {
      for (const node of id.split("->")) expect(state.nodes).toHaveProperty([node]);
    }
  });

  test("has valid hazards, and all are resolved", async () => {
    const lines = await readJsonl(`${GOLDEN}/hazards.jsonl`);
    const last = new Map(
      lines.map((line) => parse(hazardSchema, line)).map((line) => [line.hazard_id, line.status]),
    );
    expect([...last.values()]).toEqual(["resolved", "resolved"]);
  });

  test("has a valid handoff for every merged issue", async () => {
    const files = await readdir(`${GOLDEN}/handoffs`);
    const handoffs: Handoff[] = [];
    for (const file of files) {
      const handoff = parse(handoffSchema, await readJson(`${GOLDEN}/handoffs/${file}`));
      expect(file).toBe(`${handoff.issue}.json`);
      expect(state.nodes[`issue:${handoff.issue}`]?.pr?.head_sha).toBe(
        handoff.prs[0]?.head_sha as string,
      );
      handoffs.push(handoff);
    }
    const merged = Object.entries(state.nodes).filter(([, { status }]) => status === "merged");
    expect(handoffs.map(({ issue }) => `issue:${issue}`).sort()).toEqual(
      merged.map(([id]) => id).sort(),
    );
  });

  test("has a valid summary whose assets match their files", async () => {
    const summary: ExecutiveSummary = parse(
      executiveSummarySchema,
      await readJson(`${GOLDEN}/summary/executive-summary.json`),
    );
    for (const asset of summary.assets) {
      const bytes = await Bun.file(`${GOLDEN}/summary/assets/${asset.name}`).bytes();
      expect(bytes.length).toBe(asset.bytes);
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(asset.sha256);
    }
    const names = summary.assets.map(({ name }) => name);
    for (const { asset } of summary.showcase) expect(names).toContain(asset);
    for (const pr of summary.merged_prs) {
      expect(state.nodes[`issue:${pr.issue}`]?.pr?.merge_sha).toBe(pr.merge_sha as string);
    }
  });
});

test("world.json is a valid snapshot", async () => {
  const world = parse(worldSnapshotSchema, await readJson(`${FIXTURES}/world.json`));
  expect(world.leases.map(({ source }) => source)).toContain("emu-pool");
  for (const { stale, expires_at } of world.leases) expect(stale).toBe(expires_at < world.ts);
});

describe("invalid documents are rejected with the path of the problem", () => {
  test.each([
    ["an unknown kind", event({ kind: "epic.exploded" }), "kind"],
    ["a wrong version", event({ v: 2 }), "v"],
    ["seq 0", event({ seq: 0 }), "seq"],
    ["a local timestamp", event({ ts: "2026-01-05T09:00:00+01:00" }), "ts"],
    ["an impossible date", event({ ts: "2026-13-45T09:00:00.000Z" }), "ts"],
    ["an epic ID that leaves its directory", event({ epic_id: "../other" }), "epic_id"],
    ["an unknown actor", event({ actor: "child:" }), "actor"],
    ["a node ID without a known type", event({ node: "robot:1" }), "node"],
    ["a patch of the envelope", event({ patch: { seq: 3 } }), "patch.seq"],
    ["a patch that is no object", event({ patch: null }), "patch"],
    ["a patch with a bad node ID", event({ patch: { nodes: { "__proto__x": {} } } }), "patch.nodes.__proto__x"],
    ["a missing summary", event({ summary: undefined }), "summary"],
    ["a null target", event({ target: null }), "target"],
  ])("%s", (_name, value, path) => {
    expect(() => parse(epicEventSchema, value)).toThrow(`${path}: `);
  });

  test("a state with null", () => {
    const value = { ...state, epic: { ...state.epic, final_sha: null } };
    expect(() => parse(epicStateSchema, value)).toThrow("epic.final_sha: ");
  });

  test("a handoff with three PRs", async () => {
    const handoff = parse(handoffSchema, await readJson(`${GOLDEN}/handoffs/43.json`));
    const prs = [handoff.prs[0], handoff.prs[0], handoff.prs[0]];
    expect(() => parse(handoffSchema, { ...handoff, prs })).toThrow("prs: ");
  });

  test("a summary asset outside its directory", async () => {
    const path = `${GOLDEN}/summary/executive-summary.json`;
    const summary = parse(executiveSummarySchema, await readJson(path));
    for (const name of ["../x.svg", "a..b.svg", "x.html", "a/b.svg"]) {
      const assets = [{ ...summary.assets[0], name }];
      expect(() => parse(executiveSummarySchema, { ...summary, assets })).toThrow("assets[0].name: ");
    }
  });
});

test("unknown fields are accepted and kept", () => {
  expect(parse(epicEventSchema, event({ later: 1 }))).toHaveProperty("later", 1);
});
