import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KaibaDb } from "../../../server/db.ts";
import type { EpicEvent } from "../../../src/shared/contracts.ts";
import type { WaitMessage } from "../../../src/shared/waits.ts";
import { EPIC, history, iso, stateOf } from "./helpers.ts";

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function open() {
  const root = await mkdtemp(join(tmpdir(), "kaiba-waits-test-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "kaiba.sqlite");
  const connect = () => {
    const db = new KaibaDb(path);
    cleanups.push(() => db.close());
    return db;
  };
  return { db: connect(), connect };
}

const message = (extra: Partial<WaitMessage> = {}): WaitMessage => ({
  wait_id: "event:2",
  node: "issue:43",
  session_id: "a".repeat(32),
  provider: "codex",
  text: "Hello",
  sent_at: iso(1),
  automatic: false,
  status: "queued",
  error: null,
  ...extra,
});

const ingest = (db: KaibaDb, events: readonly EpicEvent[], status?: string) => {
  const state = stateOf(events);
  if (status) state.epic.status = status as typeof state.epic.status;
  db.reingestEpic({
    epicId: EPIC,
    sourceDir: "/epic",
    state,
    events,
    hazards: [],
    handoffs: [],
    summary: null,
    cursors: [],
  });
};

describe("messages to waiting agents", () => {
  test("a wait can be claimed once, also over two connections", async () => {
    const { db, connect } = await open();
    const other = connect();
    expect(db.claimWaitMessage(EPIC, message())).toBe(true);
    expect(other.claimWaitMessage(EPIC, message({ text: "Again", automatic: true }))).toBe(false);
    expect(db.claimWaitMessage(EPIC, message({ node: "issue:44" }))).toBe(true);
    expect(db.claimWaitMessage("example-app-77", message())).toBe(true);
    expect(other.waitMessages(EPIC)).toEqual([message(), message({ node: "issue:44" })]);
  });

  test("a failed message still counts", async () => {
    const { db } = await open();
    db.claimWaitMessage(EPIC, message());
    db.setWaitMessageStatus(EPIC, message(), "failed", "No quota");
    expect(db.claimWaitMessage(EPIC, message())).toBe(false);
    expect(db.waitMessages(EPIC)).toEqual([message({ status: "failed", error: "No quota" })]);
  });

  test("with a limit, a message to the same node blocks another wait", async () => {
    const { db } = await open();
    db.claimWaitMessage(EPIC, message({ sent_at: iso(10) }));
    const next = message({ wait_id: "event:9", sent_at: iso(60) });
    expect(db.claimWaitMessage(EPIC, next, iso(0))).toBe(false);
    expect(db.claimWaitMessage(EPIC, next, iso(10))).toBe(true);
  });

  test("a new ingest keeps the messages", async () => {
    const { db } = await open();
    ingest(db, history());
    db.claimWaitMessage(EPIC, message());
    ingest(db, history({}));
    expect(db.waitMessages(EPIC)).toHaveLength(1);
  });

  test("what was open at a restart has failed", async () => {
    const { db } = await open();
    const statuses = ["queued", "sending", "delivered", "stopped"] as const;
    for (const [index, status] of statuses.entries()) {
      const one = message({ wait_id: `event:${index}`, sent_at: iso(index) });
      db.claimWaitMessage(EPIC, one);
      db.setWaitMessageStatus(EPIC, one, status, null);
    }
    db.failOpenWaitMessages("Kaiba restarted");
    expect(db.waitMessages(EPIC).map(({ status, error }) => [status, error])).toEqual([
      ["failed", "Kaiba restarted"],
      ["failed", "Kaiba restarted"],
      ["delivered", null],
      ["stopped", null],
    ]);
  });
});

test("reads the events of an epic from one on, and only the epics that are open", async () => {
  const { db } = await open();
  ingest(db, history({}, {}));
  expect(db.getEpicEventRows(EPIC, 2).map(({ event }) => event.seq)).toEqual([2, 3]);
  expect(db.openEpicIds()).toEqual([EPIC]);
  const [before] = db.getEpicEventRows(EPIC, 1);
  for (const status of ["closed", "failed"]) {
    ingest(db, history({}, {}), status);
    expect(db.openEpicIds()).toEqual([]);
  }
  expect(db.getEpicEventRows(EPIC, 1)[0]?.id).toBeGreaterThan(before?.id ?? 0);
});
