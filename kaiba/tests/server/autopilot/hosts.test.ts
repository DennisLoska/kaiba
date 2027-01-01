import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createSessionHost, createT3Host, isThreadId, type Sessions } from "../../../server/autopilot/hosts.ts";
import type { DeliveryWatch } from "../../../server/sessions/delivery.ts";
import { T3Reader } from "../../../server/sessions/t3-reader.ts";
import { toThread } from "../../../server/truth/status.ts";
import type { DeliveryStatus, SessionState } from "../../../src/shared/sessions.ts";
import { makeHost, makeTempDir } from "../sessions/helpers.ts";
import { T3Database } from "../sessions/t3-database.ts";
import { at, iso } from "../waits/helpers.ts";

const signal = new AbortController().signal;
const QUESTION = { header: "Name", question: "Which name?", options: [{ label: "A", description: "" }] };

async function setupT3() {
  const root = await makeTempDir();
  const userdataDir = join(root, "t3", "userdata");
  const t3Db = new T3Database(userdataDir);
  const { options, calls, bin } = await makeHost(root);
  const host = createT3Host({ userdataDir, env: options.env, run: options.run, now: () => at(100) });
  const seen = async (id: string) => {
    const reading = await new T3Reader(userdataDir, { ttlMs: 0 }).read(at(100), [id]);
    const thread = reading?.byId.get(id);
    return thread ? toThread(thread, "", "event").shown : null;
  };
  return { host, t3Db, calls, bin, userdataDir, root, seen };
}

describe("T3 Code", () => {
  test("gets each text on stdin, and no argument that could be an option", async () => {
    const { host, calls, bin, root, userdataDir } = await setupT3();
    await host.send("a", "--json; rm -r $(pwd)", signal);
    await host.answer("a", "Yes", signal);
    await host.switchModel("a", { provider: "codex", model: "some/model" }, signal);
    const base = ["--base-dir", join(root, "t3")];
    expect(calls).toMatchObject([
      { command: join(bin, "t3"), args: ["thread", "send", ...base, "a", "-"], input: "--json; rm -r $(pwd)", cwd: userdataDir },
      { args: ["thread", "send", ...base, "a", "-"], input: "Yes" },
      { args: ["thread", "configure", ...base, "--provider", "codex", "--model", "some/model", "a"] },
    ]);
    for (const id of ["--help", "", "a b", "-"]) {
      expect(isThreadId(id)).toBe(false);
      await expect(host.send(id, "Hello", signal)).rejects.toThrow("an ID that Kaiba does not use");
      await expect(host.switchModel(id, { provider: "codex", model: "m" }, signal)).rejects.toThrow("an ID");
    }
    expect(calls).toHaveLength(3);
    const delegated = "thread:delegated-task:command%3Amcp%3A1f0e%3Adelegate-task%3Areview";
    await host.send(delegated, "Hello", signal);
    expect(calls[3]?.args.at(-2)).toBe(delegated);
  });

  test("is read again at once, and another question is another state", async () => {
    const { host, t3Db, seen } = await setupT3();
    const run = t3Db.thread("a").run("a", { startedAt: iso(1) });
    t3Db.ask("a", run, iso(2), [QUESTION]);
    const thread = await seen("a");
    const blocked = [{ id: "a", thread, isHelper: false }];
    expect(thread?.state).toBe("asking");
    expect(await host.check(blocked)).toBeNull();
    // Of the same time, with other words.
    t3Db.db.exec("UPDATE orchestration_v2_projection_turn_items SET payload_json = replace(payload_json, 'Which', 'What')");
    expect(await host.check(blocked)).toBe("The thread has changed");
    // No message could be told from an answer.
    expect(await host.check([{ id: "a", thread, isHelper: true }])).toBe("The thread has changed");
    t3Db.thread("boss");
    expect(await host.check([{ id: "boss", thread: null, isHelper: true }])).toBeNull();
    expect(await host.check([{ id: "gone", thread: null, isHelper: true }])).toBe("The thread no longer exists");
    t3Db.db.exec("UPDATE orchestration_v2_projection_metadata SET schema_version = 3");
    await expect(host.check(blocked)).rejects.toThrow("unknown version 3");
  }, 60_000);

  test("says which model a thread has", async () => {
    const { host, t3Db } = await setupT3();
    t3Db.thread("a");
    expect(await host.modelOf("a")).toBeNull();
    t3Db.db.exec(`UPDATE orchestration_v2_projection_threads
      SET payload_json = json_set(payload_json, '$.modelSelection', json('{"instanceId":"codex","model":"m"}'))`);
    expect(await host.modelOf("a")).toEqual({ provider: "codex", model: "m" });
  });
});

describe("a session", () => {
  const setup = (state: Partial<SessionState> = {}) => {
    const calls: string[] = [];
    let watch: DeliveryWatch = {};
    const sessions: Sessions = {
      strongMatches: async () => null,
      state: async () => ({ sendMode: "when-idle", sendReason: null, held: false, deliveries: [], interrupt: { deliveryId: null, reason: null }, ...state }),
      send(id, text, given = {}) {
        calls.push(`send ${id} ${text}`);
        watch = given;
        return { id: "d", status: "queued", createdAt: iso(0), error: null };
      },
      interrupt(_id, delivery) {
        calls.push(`interrupt ${delivery}`);
        return { refusal: "" };
      },
    };
    const become = (status: DeliveryStatus, error: string | null = null) =>
      watch.onChange?.({ id: "d", status, createdAt: iso(0), error });
    const host = createSessionHost("codex", sessions, { queuedMs: 40, takenMs: 10 });
    return { host, calls, become, isWanted: () => watch.isWanted?.() };
  };
  const agents = [{ id: "s", thread: null, isHelper: false }];

  test("has to be free, and takes only messages", async () => {
    expect(await setup().host.check(agents)).toBeNull();
    expect(await setup({ held: true }).host.check(agents)).toBe("Another program has the session");
    expect(await setup({ held: null }).host.check(agents)).toBe("Another program has the session");
    expect(await setup({ sendMode: "unsupported", sendReason: "No folder" }).host.check(agents)).toBe("No folder");
    expect(await setup({ held: true }).host.unreachable("s")).toBe("Another program has the session");
    const { host } = setup();
    expect(await host.unreachable("s")).toBeNull();
    expect([...host.capabilities]).toEqual(["send", "resume"]);
    await expect(host.answer("s", "Yes", signal)).rejects.toThrow("cannot do this");
  });

  test("has the message when its turn ends, or has run for a while", async () => {
    const ended = setup();
    const first = ended.host.send("s", "Hello", signal);
    ended.become("sending");
    ended.become("delivered");
    await first;
    const long = setup();
    const second = long.host.resume("s", "Hello", signal);
    long.become("sending");
    await second;
    expect(long.calls).toEqual(["send s Hello"]);
  });

  test("gives its error, and a message that has to wait is withdrawn", async () => {
    const failing = setup();
    const first = failing.host.send("s", "Hello", signal);
    failing.become("failed", "The agent ended with code 1");
    await expect(first).rejects.toThrow("The agent ended with code 1");
    const busy = setup();
    const second = busy.host.send("s", "Hello", signal);
    expect(busy.isWanted()).toBe(true);
    await expect(second).rejects.toThrow("The session was busy");
    expect(busy.calls).toEqual(["send s Hello", "interrupt d"]);
    expect(busy.isWanted()).toBe(false);
  });
});
