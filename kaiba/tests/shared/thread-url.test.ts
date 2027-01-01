import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isActive } from "../../src/shared/activity.ts";
import { epicEventSchema, epicStateSchema, parse } from "../../src/shared/schemas.ts";
import { readJson, readJsonl } from "../fixtures.ts";

const GATE = join(import.meta.dirname, "../../../bin/epic-gate");
const URL = "t3-thread://v2/example/43";
const NODE = { type: "issue", label: "First", status: "pending" };
const EPIC = {
  title: "T",
  repo: "example/app",
  issue: 7,
  url: "https://github.com/example/app/issues/7",
  status: "active",
  phase: "execution",
  provenance: "live",
};

let root = "";
const run = (command: string[]) =>
  Bun.spawnSync(command, {
    cwd: root,
    env: { PATH: process.env.PATH, HOME: root, XDG_STATE_HOME: join(root, "state"), GIT_CONFIG_GLOBAL: "/dev/null" },
  });
const emit = (kind: string, ...more: string[]) =>
  run([GATE, "event", "emit", "--epic", "example-app-7", "--kind", kind, "--actor", "coordinator", "--summary", "x", ...more]);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kaiba-gate-test-"));
  expect(run(["git", "init", "-q"]).exitCode).toBe(0);
  const patch = JSON.stringify({ epic: EPIC, nodes: { "issue:43": NODE } });
  expect(emit("epic.started", "--patch", patch).exitCode).toBe(0);
});
afterAll(() => rm(root, { recursive: true, force: true }));

test("Kaiba accepts the event and the state that --thread-url makes", async () => {
  const { exitCode, stderr } = emit("child.launched", "--node", "issue:43", "--status", "running", "--thread-url", URL);
  expect([exitCode, stderr.toString()]).toEqual([0, ""]);
  const dir = join(root, ".git/info/epics/example-app-7");
  const event = parse(epicEventSchema, (await readJsonl(join(dir, "events.jsonl"))).at(-1));
  const thread = { url: URL, status: "launched" };
  expect(event.patch).toEqual({ nodes: { "issue:43": { status: "running", thread } } });
  const node = parse(epicStateSchema, await readJson(join(dir, "state.json"))).nodes["issue:43"];
  expect(node).toMatchObject({ status: "running", thread });
  // The thread alone never makes a node look busy, as nothing says when it has ended.
  expect(node && isActive({ ...node, status: "waiting" })).toBe(false);
});
