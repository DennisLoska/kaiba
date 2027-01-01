import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../../server/config.ts";
import { type GateWait, readGateWaits, worldWaits } from "../../server/gate-waits.ts";
import { readWorldSnapshot, worldStateKey } from "../../server/world.ts";
import type { GpuClaim, WaitResource, WorldLease } from "../../src/shared/contracts.ts";

const NOW = "2026-01-05T11:15:00.000Z";
const EPIC = "example-app-42";
const CARD = "0000:01:00.0";
const OTHER_CARD = "0000:02:00.0";
const clock = (minute: number) => `2026-01-05T11:${String(minute).padStart(2, "0")}:00.000Z`;
const idOf = (digit: string) => digit.repeat(32);

const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
});
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kaiba-gate-waits-test-"));
  tempDirs.push(dir);
  return dir;
}

const who = (owner: string, epic_id: string | null = EPIC) => ({ owner, epic_id });
const emulator = (device: string | null = null): WaitResource => ({
  kind: "lease",
  class: "emulators",
  scope: null,
  device,
  need_bytes: null,
});
const gpu = (type: "use" | "change", target: string, pool = CARD): WaitResource => ({
  kind: "gpu",
  type,
  pool,
  target,
  need_bytes: null,
});

const gateWait = (extra: Partial<GateWait> = {}): GateWait => ({
  v: 1,
  id: idOf("a"),
  ...who("child:43"),
  resource: emulator(),
  state: "waiting",
  reason: "full",
  blocked_by: [],
  deadlock: null,
  since: clock(5),
  asked_at: clock(14),
  expires_at: clock(24),
  ...extra,
});

const lease = (extra: Partial<WorldLease> = {}): WorldLease => ({
  class: "emulators",
  scope: null,
  slot: 0,
  ...who("child:44"),
  acquired_at: clock(0),
  expires_at: clock(40),
  stale: false,
  source: "agent-world",
  device: null,
  need_bytes: null,
  ...extra,
});

const claim = (owner: string, target: string, extra: Record<string, unknown> = {}) =>
  ({
    v: 1,
    type: "use",
    pool: CARD,
    target,
    ...who(owner),
    need_bytes: null,
    measured_bytes: null,
    acquired_at: clock(0),
    renewed_at: clock(0),
    expires_at: clock(40),
    ...extra,
  }) as GpuClaim;
const change = (owner: string, target: string, state: "pending" | "held", extra = {}) =>
  claim(owner, target, { type: "change", state, reason: "reconfigure", note: "More context", ...extra });

const view = (waits: GateWait[], leases: WorldLease[] = [], claims: GpuClaim[] = []) =>
  worldWaits(waits, leases, claims, NOW);
const blockers = (...args: Parameters<typeof view>) => view(...args)[0]?.blocked_by.map(({ owner }) => owner);

describe("the wait files", () => {
  const file = ({ id: _, ...wait }: GateWait = gateWait()) => JSON.stringify(wait);

  test("are read by their names, and everything else in the folder is ignored", async () => {
    const dir = await makeTempDir();
    await writeFile(join(dir, `${idOf("a")}.json`), file());
    await writeFile(join(dir, `.${idOf("b")}.json`), file());
    await writeFile(join(dir, "short.json"), file());
    await writeFile(join(dir, `${idOf("c")}.json`), "{not json");
    await writeFile(join(dir, `${idOf("d")}.tmp`), file());
    await symlink(join(dir, `${idOf("a")}.json`), join(dir, `${idOf("e")}.json`));
    expect(await readGateWaits(dir)).toEqual([gateWait()]);
    expect(await readGateWaits(join(dir, "missing"))).toEqual([]);
  });

  test.each<[string, object]>([
    ["another version", { v: 2 }],
    ["an unknown reason", { reason: "mood" }],
    ["an unknown state", { state: "over" }],
    ["an unknown kind", { resource: { ...emulator(), kind: "printer" } }],
    ["a class with a wrong scope", { resource: { ...emulator(), class: "repo-release" } }],
    ["an unknown claim type", { resource: { ...gpu("use", "app"), type: "look" } }],
    ["a card that is none", { resource: gpu("use", "app", "card0") }],
    ["a holder without a name", { blocked_by: [who("")] }],
    ["a circle without a resource", { state: "deadlock", deadlock: { cycle: [who("child:43")], release: [] } }],
    ["a local time", { since: "2026-01-05 11:05" }],
  ])("with %s are ignored", async (_what, change) => {
    const dir = await makeTempDir();
    await writeFile(join(dir, `${idOf("a")}.json`), file({ ...gateWait(), ...change } as GateWait));
    expect(await readGateWaits(dir)).toEqual([]);
  });

  test("come oldest first, and those that are over do not come", () => {
    const waits = [
      gateWait({ id: idOf("c"), since: clock(9) }),
      gateWait({ id: idOf("b"), since: clock(2) }),
      gateWait({ id: idOf("a"), since: clock(9) }),
      gateWait({ id: idOf("d"), since: clock(1), expires_at: NOW }),
    ];
    expect(view(waits).map(({ id }) => id[0])).toEqual(["b", "a", "c"]);
    const { v: _v, state: _state, ...shown } = gateWait();
    expect(view([gateWait()])).toEqual([shown]);
  });
});

describe("who blocks a lease", () => {
  const stored = [who("child:99")];

  test("is who holds one now, each once, and not who is in the file", () => {
    const leases = [
      lease(),
      lease({ slot: 1 }),
      // All emulators are in use, and one of them is its own.
      lease({ slot: 2, ...who("child:43") }),
      lease({ slot: 3, ...who("example-mobile", null), source: "emu-pool" }),
      lease({ slot: 4, ...who("child:45"), stale: true }),
      lease({ slot: 5, ...who("child:46"), expires_at: NOW }),
      lease({ class: "heavy-tmp-db", ...who("child:47") }),
    ];
    expect(view([gateWait({ blocked_by: stored })], leases)[0]?.blocked_by).toEqual([
      who("child:44"),
      who("child:43"),
      who("example-mobile", null),
    ]);
    expect(blockers([gateWait({ blocked_by: stored })])).toEqual([]);
  });

  test("of a repo is the holder for that repo", () => {
    const resource = (scope: string): WaitResource => ({ ...emulator(), class: "repo-release", scope }) as WaitResource;
    const leases = [lease({ class: "repo-release", scope: "example/app" })];
    expect(blockers([gateWait({ resource: resource("example/app") })], leases)).toEqual(["child:44"]);
    expect(blockers([gateWait({ resource: resource("example/docs") })], leases)).toEqual([]);
  });

  test("for a named emulator is who holds that one", () => {
    const resource = emulator("emulator-5554");
    const named = lease({ device: "emulator-5554" });
    const other = lease({ slot: 1, ...who("child:45"), device: "emulator-5556" });
    for (const reason of ["device", "full"] as const) {
      expect(blockers([gateWait({ resource, reason })], [named, other])).toEqual(["child:44"]);
    }
    expect(blockers([gateWait({ resource, reason: "device" })], [other])).toEqual([]);
    // Nobody has this one, but there is no slot for it.
    expect(blockers([gateWait({ resource, reason: "full" })], [other])).toEqual(["child:45"]);
  });

  test("for temp space is every other holder, or nobody when it does not fit without them either", () => {
    const resource = { ...emulator(), class: "heavy-tmp-db", need_bytes: 2 ** 31 } as WaitResource;
    const leases = ["child:43", "child:44"].map((owner) => lease({ class: "heavy-tmp-db", owner }));
    const wait = gateWait({ resource, reason: "space", blocked_by: stored });
    expect(blockers([wait], leases)).toEqual(["child:44"]);
    expect(blockers([{ ...wait, blocked_by: [] }], leases)).toEqual([]);
  });

  test("by a turn are those of the file that still wait for it", () => {
    const names = ["child:44", "child:45", "child:46", "child:47"];
    const wait = gateWait({ reason: "turn", blocked_by: names.map((name) => who(name)), since: clock(9) });
    const others = [
      gateWait({ id: idOf("b"), ...who("child:44"), since: clock(1) }),
      gateWait({ id: idOf("c"), ...who("child:45"), since: clock(1), expires_at: NOW }),
      gateWait({ id: idOf("d"), ...who("child:46"), since: clock(1), resource: gpu("use", "app") }),
      gateWait({ id: idOf("e"), ...who("child:47", "example-app-77"), since: clock(1) }),
    ];
    const held = [lease({ ...who("child:45") })];
    expect(view([wait, ...others], held).at(-1)?.blocked_by).toEqual([who("child:44")]);
  });
});

describe("who blocks a graphics card", () => {
  const names = ["child:44", "child:45"].map((name) => who(name));

  test("are those of the file that still have a claim on the program, on any card", () => {
    const wait = gateWait({ resource: gpu("change", "app"), reason: "in-use", blocked_by: names });
    const of = (...claims: GpuClaim[]) => blockers([wait], [], claims);
    expect(of(claim("child:44", "app"), claim("child:45", "app", { pool: OTHER_CARD }))).toEqual(["child:44", "child:45"]);
    expect(of(claim("child:44", "app", { expires_at: NOW }), claim("child:45", "voice"))).toEqual([]);
    expect(of(claim("child:44", "app", { epic_id: null }), claim("child:46", "app"))).toEqual([]);
  });

  test("for memory are those that still have any claim on the card", () => {
    const wait = gateWait({ resource: gpu("use", "app"), reason: "no-room", blocked_by: names });
    const claims = [claim("child:44", "voice"), claim("child:45", "app", { pool: OTHER_CARD })];
    expect(blockers([wait], [], claims)).toEqual(["child:44"]);
  });

  test("for a change is who still changes the program", () => {
    const wait = gateWait({ resource: gpu("use", "app"), reason: "change", blocked_by: names });
    expect(blockers([wait], [], [change("child:44", "app", "held"), claim("child:45", "app")])).toEqual(["child:44"]);
  });

  test("by a turn are those that still wait, also with a change of the installed version", () => {
    const wait = gateWait({ resource: gpu("use", "app"), reason: "turn", blocked_by: names });
    const older = gateWait({ id: idOf("b"), ...who("child:44"), resource: gpu("use", "voice"), since: clock(9) });
    expect(blockers([wait, older], [], [change("child:45", "app", "pending")])).toEqual(["child:44", "child:45"]);
    expect(blockers([wait], [], [claim("child:44", "app"), change("child:45", "app", "held")])).toEqual([]);
  });
});

describe("a circle", () => {
  // 43 holds an emulator and wants the program. 44 uses the program and wants an emulator.
  const deadlock = {
    cycle: [
      { ...who("child:43"), resource: gpu("change", "app") },
      { ...who("child:44"), resource: emulator() },
    ],
    release: [emulator()],
  };
  const mine = gateWait({
    resource: gpu("change", "app"),
    reason: "in-use",
    state: "deadlock",
    blocked_by: [who("child:44")],
    deadlock,
  });
  const other = gateWait({ id: idOf("b"), ...who("child:44"), since: clock(7) });
  const leases = [lease(who("child:43"))];
  const claims = [claim("child:44", "app")];
  const circle = (...args: Parameters<typeof view>) => view(...args)[0]?.deadlock;

  test("stays while each agent waits for what the next one holds", () => {
    expect(circle([mine, other], leases, claims)).toEqual(deadlock);
    expect(view([mine, other], leases, claims)[1]?.deadlock).toBeNull();
  });

  test.each<[string, Parameters<typeof view>]>([
    ["another agent does not wait any more", [[mine], leases, claims]],
    ["its wait is over", [[mine, { ...other, expires_at: NOW }], leases, claims]],
    ["it waits for something else", [[mine, { ...other, resource: emulator("emulator-5554") }], leases, claims]],
    ["the agent has released what the last one waits for", [[mine, other], [], claims]],
    ["the next one has released what it waits for", [[mine, other], leases, []]],
    ["the next one only uses another program", [[mine, other], leases, [claim("child:44", "voice")]]],
    ["the gate took it back", [[{ ...mine, state: "waiting" }, other], leases, claims]],
    ["it has no agents", [[{ ...mine, deadlock: { cycle: [], release: [] } }, other], leases, claims]],
  ])("is over when %s", (_what, args) => {
    expect(circle(...args)).toBeNull();
  });

  test("can have an agent that waits with a pending change of the installed version", () => {
    const waitsToo = { ...who("child:44"), resource: gpu("change", "voice") };
    const all = { cycle: [deadlock.cycle[0]!, waitsToo], release: [gpu("use", "voice")] };
    const held = [...claims, claim("child:43", "voice"), change("child:44", "voice", "pending")];
    expect(circle([{ ...mine, deadlock: all }], [], held)).toEqual(all);
    expect(circle([{ ...mine, deadlock: all }], [], held.slice(0, 2))).toBeNull();
  });

  test("can be one agent that holds every emulator", () => {
    const alone = { cycle: [{ ...who("child:43"), resource: emulator() }], release: [emulator()] };
    const wait = gateWait({ state: "deadlock", deadlock: alone });
    expect(circle([wait], leases)).toEqual(alone);
    expect(circle([wait], [])).toBeNull();
  });

  test("follows memory by the card", () => {
    const resource = gpu("use", "train");
    const own = { cycle: [{ ...who("child:43"), resource }, deadlock.cycle[1]!], release: [emulator()] };
    const wait = gateWait({ resource, reason: "no-room", state: "deadlock", deadlock: own });
    expect(circle([wait, other], leases, [claim("child:44", "voice")])).toEqual(own);
    expect(circle([wait, other], leases, [claim("child:44", "voice", { pool: OTHER_CARD })])).toBeNull();
  });
});

describe("the snapshot of the world", () => {
  async function makeHost() {
    const root = await makeTempDir();
    const waitsDir = join(root, "waits");
    await mkdir(waitsDir);
    const write = ({ id, ...wait }: GateWait) => writeFile(join(waitsDir, `${id}.json`), JSON.stringify(wait));
    const read = (extra: { waitsDir?: string } = {}) =>
      readWorldSnapshot({
        leasesDir: join(root, "leases"),
        emuPoolDir: null,
        quotaLedgerPaths: [],
        procDir: join(root, "proc"),
        now: () => Date.parse(NOW),
        checkPostgres: async () => "unknown",
        readTmpUsage: async () => null,
        readEmulators: async () => [],
        readGpus: async () => [],
        ...extra,
      });
    return { root, write, read };
  }

  test("has the waits of the folder next to the leases, or of another one", async () => {
    const { root, write, read } = await makeHost();
    expect((await read()).waits).toEqual([]);
    await mkdir(join(root, "gpu"));
    await writeFile(join(root, "gpu", "claim.json"), JSON.stringify(claim("child:44", "app")));
    await write(gateWait({ resource: gpu("change", "app"), reason: "in-use", blocked_by: [who("child:44"), who("child:45")] }));
    expect((await read()).waits).toMatchObject([{ id: idOf("a"), blocked_by: [who("child:44")] }]);
    expect((await read({ waitsDir: join(root, "other") })).waits).toEqual([]);
  });

  test("is a new one when a wait changes, and not when the agent only asks again", async () => {
    const { write, read } = await makeHost();
    const key = async (extra: Partial<GateWait>) => {
      await write(gateWait(extra));
      return worldStateKey(await read());
    };
    const before = await key({});
    expect(await key({ asked_at: clock(15), expires_at: clock(25) })).toBe(before);
    expect(await key({ reason: "turn" })).not.toBe(before);
    expect(await key({ since: clock(6) })).not.toBe(before);
    expect(await key({ expires_at: NOW })).not.toBe(before);
  });
});

test("waitsDir is next to the other folders of the gate, and KAIBA_WAITS_DIR changes it", () => {
  expect(loadConfig({ XDG_STATE_HOME: "/tmp/state" }).waitsDir).toBe("/tmp/state/agent-world/waits");
  expect(loadConfig({ KAIBA_WAITS_DIR: "/tmp/custom-waits" }).waitsDir).toBe("/tmp/custom-waits");
});
