import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { basename } from "node:path";
import {
  type CouncilSeat,
  EVENT_KINDS,
  type EpicEvent,
  type ExecutiveSummary,
  type Handoff,
  type HandoffPr,
  LEASE_CLASSES,
  TERMINAL_NODE_STATUSES,
  type WorldLease,
} from "../../src/shared/contracts.ts";
import {
  epicEventSchema,
  epicStateSchema,
  executiveSummarySchema,
  handoffSchema,
  hazardSchema,
  leaseFileSchema,
  parse,
  worldSnapshotSchema,
} from "../../src/shared/schemas.ts";
import { readGateWaits, worldWaits } from "../../server/gate-waits.ts";
import { readGpuClaims } from "../../server/gpu.ts";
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

test("world.json is what the lease files say at that time", async () => {
  const world = parse(worldSnapshotSchema, await readJson(`${FIXTURES}/world.json`));
  const leases: WorldLease[] = [];
  for (const directory of await readdir(`${FIXTURES}/agent-world/leases`)) {
    const path = `${FIXTURES}/agent-world/leases/${directory}/lease.json`;
    const file = parse(leaseFileSchema, await readJson(path));
    const { v: _v, pid: _pid, renewed_at: _renewed, ...lease } = file;
    const scope = lease.scope === null ? [] : [encodeURIComponent(lease.scope)];
    expect(directory).toBe(`${[lease.class, ...scope, lease.slot].join("__")}.lock`);
    leases.push({
      ...lease,
      stale: lease.expires_at <= world.ts,
      source: "agent-world",
      device: lease.device ?? null,
      need_bytes: lease.need_bytes ?? null,
    });
  }
  const emu = JSON.parse(
    await Bun.file(`${FIXTURES}/emu-pool/leases/slot-1.lock/lease.json`).text(),
  );
  leases.push({
    class: "emulators",
    scope: null,
    slot: emu.slot,
    owner: basename(emu.worktree),
    epic_id: null,
    acquired_at: emu.acquiredAt,
    expires_at: new Date(Date.parse(emu.lastHeartbeatAt) + emu.ttlMs).toISOString(),
    stale: false,
    device: emu.serial,
    need_bytes: null,
    source: "emu-pool",
  });
  const byClass = (a: WorldLease, b: WorldLease) => a.class.localeCompare(b.class);
  expect(leases.sort(byClass)).toEqual([...world.leases].sort(byClass));
});

describe("invalid documents are rejected with the path of the problem", () => {
  test.each([
    ["an unknown kind", event({ kind: "epic.exploded" }), "kind"],
    ["a wrong version", event({ v: 2 }), "v"],
    ["seq 0", event({ seq: 0 }), "seq"],
    ["a local timestamp", event({ ts: "2026-01-05T09:00:00+01:00" }), "ts"],
    ["an impossible date", event({ ts: "2026-13-45T09:00:00.000Z" }), "ts"],
    ["a day that does not exist", event({ ts: "2026-02-30T09:00:00.000Z" }), "ts"],
    ["an epic ID that leaves its directory", event({ epic_id: "../other" }), "epic_id"],
    ["an unknown actor", event({ actor: "child:" }), "actor"],
    ["a node ID without a known type", event({ node: "robot:1" }), "node"],
    ["a patch of the envelope", event({ patch: { seq: 3 } }), "patch.seq"],
    ["a patch that is no object", event({ patch: null }), "patch"],
    ["a patch with a bad node ID", event({ patch: { nodes: { "__proto__x": {} } } }), "patch.nodes.__proto__x"],
    ["a patch that deletes all nodes", event({ patch: { nodes: null } }), "patch.nodes"],
    ["null in an array of a patch", event({ patch: { epic: { charter: { a: [{ b: null }] } } } }), "patch.epic.charter.a[0].b"],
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

test("a summary with assets that contradict each other is rejected", async () => {
  const path = `${GOLDEN}/summary/executive-summary.json`;
  const summary = parse(executiveSummarySchema, await readJson(path));
  const [light, dark] = summary.assets;
  const [shown] = summary.showcase;
  for (const [change, message] of [
    [{ assets: [{ ...light, mime: "image/png" }, dark] }, "assets[0].mime: "],
    [{ assets: [light, light] }, "assets[1].name: "],
    [{ showcase: [{ ...shown, asset: "missing.png" }] }, "showcase[0].asset: "],
  ] as const) {
    expect(() => parse(executiveSummarySchema, { ...summary, ...change })).toThrow(message);
  }
});

test("a lease with the wrong scope or owner is rejected", async () => {
  const world = parse(worldSnapshotSchema, await readJson(`${FIXTURES}/world.json`));
  const file = await readJson(`${FIXTURES}/agent-world/leases/heavy-tmp-db__0.lock/lease.json`);
  for (const [change, field] of [
    [{ class: "repo-release", scope: null }, "scope"],
    [{ class: "gpu-card" }, "class"],
    [{ class: "printer" }, "class"],
    [{ owner: "" }, "owner"],
    [{ owner: "x".repeat(101) }, "owner"],
  ] as const) {
    expect(() => parse(leaseFileSchema, { ...(file as object), ...change })).toThrow(`${field}: `);
    const leases = [{ ...world.leases[0], ...change }];
    expect(() => parse(worldSnapshotSchema, { ...world, leases })).toThrow(`leases[0].${field}: `);
  }
});

test("world.json has the waits of the wait files at that time", async () => {
  const world = parse(worldSnapshotSchema, await readJson(`${FIXTURES}/world.json`));
  const files = await readGateWaits(`${FIXTURES}/agent-world/waits`);
  const claims = await readGpuClaims(`${FIXTURES}/agent-world/gpu`);
  expect(worldWaits(files, world.leases, claims, world.ts)).toEqual(world.waits);
});

test("worldSnapshotSchema requires valid waits", async () => {
  const base = (await readJson(`${FIXTURES}/world.json`)) as Record<string, unknown>;
  const holder = { owner: "child:44", epic_id: "example-app-42" };
  const resource = { kind: "lease", class: "emulators", scope: null, device: null, need_bytes: null };
  const wait = {
    id: "a".repeat(32),
    owner: "child:43",
    epic_id: null,
    resource,
    reason: "full",
    blocked_by: [holder],
    deadlock: { cycle: [{ ...holder, resource }], release: [resource] },
    since: "2026-01-05T11:00:00.000Z",
    asked_at: "2026-01-05T11:10:00.000Z",
    expires_at: "2026-01-05T11:20:00.000Z",
  };
  const withWait = (change: object) => parse(worldSnapshotSchema, { ...base, waits: [{ ...wait, ...change }] });
  withWait({});
  withWait({ deadlock: null, resource: { kind: "gpu", type: "use", pool: "0000:01:00.0", target: "app", need_bytes: 0 } });
  expect(() => parse(worldSnapshotSchema, { ...base, waits: undefined })).toThrow("waits: ");
  for (const [change, field] of [
    [{ id: "../a" }, "id"],
    [{ reason: "mood" }, "reason"],
    [{ resource: { ...resource, kind: "printer" } }, "resource.kind"],
    [{ resource: { ...resource, scope: "example/app" } }, "resource.scope"],
    [{ resource: { ...resource, kind: "gpu" } }, "resource.type"],
    [{ blocked_by: [{ owner: "child:44" }] }, "blocked_by[0].epic_id"],
    [{ deadlock: { cycle: [holder], release: [] } }, "deadlock.cycle[0].resource"],
    [{ deadlock: { cycle: [], release: [null] } }, "deadlock.release[0]"],
  ] as const) {
    expect(() => withWait(change)).toThrow(`waits[0].${field}: `);
  }
});

test("LEASE_CLASSES has no GPU lease classes", () => {
  expect(LEASE_CLASSES).toEqual(["emulators", "heavy-tmp-db", "repo-release", "repo-migration"]);
});

test("a lease file of an older version needs neither of the new fields, but they must be right", async () => {
  const file = await readJson(`${FIXTURES}/agent-world/leases/repo-release__example%2Fapp__0.lock/lease.json`);
  expect(file).not.toHaveProperty("device");
  parse(leaseFileSchema, file);
  parse(leaseFileSchema, { ...(file as object), device: null, need_bytes: null });
  for (const [change, field] of [
    [{ device: "emulator-555" }, "device"],
    [{ device: "192.168.0.7:5555" }, "device"],
    [{ need_bytes: 0 }, "need_bytes"],
    [{ need_bytes: 1.5 }, "need_bytes"],
  ] as const) {
    expect(() => parse(leaseFileSchema, { ...(file as object), ...change })).toThrow(`${field}: `);
  }
});

test("worldSnapshotSchema requires device and need_bytes of a lease, and both limits of tmp", async () => {
  const base = parse(worldSnapshotSchema, await readJson(`${FIXTURES}/world.json`));
  for (const field of ["device", "need_bytes"]) {
    const leases = [{ ...base.leases[0], [field]: undefined }];
    expect(() => parse(worldSnapshotSchema, { ...base, leases })).toThrow(`leases[0].${field}: `);
  }
  for (const field of ["limit_bytes", "reserved_bytes"]) {
    const tmp = { ...base.tmp, [field]: undefined };
    expect(() => parse(worldSnapshotSchema, { ...base, tmp })).toThrow(`tmp.${field}: `);
  }
});

test("worldSnapshotSchema requires valid observed devices, for emulators only", async () => {
  const base = (await readJson(`${FIXTURES}/world.json`)) as Record<string, unknown>;
  const holder = { owner: "child:43", epic_id: null, source: "agent-world" };
  const device = {
    name: "example-avd",
    serial: "emulator-5554",
    started_at: "2026-01-05T11:06:00.000Z",
    holder: null,
    unheld: "no-lease",
  };
  const observe = (devices: unknown, leaseClass = "emulators") =>
    parse(worldSnapshotSchema, { ...base, observed: [{ class: leaseClass, devices }] });
  const at = "observed[0].devices";

  observe(null);
  observe([]);
  observe([device, { ...device, serial: null, started_at: null, holder, unheld: null }]);

  expect(() => parse(worldSnapshotSchema, { ...base, observed: undefined })).toThrow("observed: ");
  expect(() => observe([], "heavy-tmp-db")).toThrow("observed[0].class: ");
  expect(() => observe(undefined)).toThrow(`${at}: `);
  expect(() => observe(Array.from({ length: 21 }, () => device))).toThrow(`${at}: `);
  for (const [change, field] of [
    [{ name: "x".repeat(101) }, "name"],
    [{ name: "" }, "name"],
    [{ serial: "5554" }, "serial"],
    [{ started_at: "yesterday" }, "started_at"],
    [{ holder: { ...holder, source: "adb" } }, "holder.source"],
    [{ unheld: "lost" }, "unheld"],
    // There is a reason exactly when there is no holder.
    [{ unheld: null }, "unheld"],
    [{ holder }, "unheld"],
  ] as const) {
    expect(() => observe([{ ...device, ...change }])).toThrow(`${at}[0].${field}: `);
  }
});

test("worldSnapshotSchema validates gpus, nullability, enums, and non-negative bytes", async () => {
  const base = (await readJson(`${FIXTURES}/world.json`)) as Record<string, unknown>;
  expect(parse(worldSnapshotSchema, { ...base, gpus: null })).toHaveProperty("gpus", null);
  expect(parse(worldSnapshotSchema, { ...base, gpus: [] })).toHaveProperty("gpus", []);
  expect(() => parse(worldSnapshotSchema, { ...base, gpus: undefined })).toThrow("gpus: ");

  const sampleGpu = {
    id: "0000:01:00.0",
    name: "Example Dedicated GPU",
    total_bytes: 1024,
    used_bytes: 512,
    reserved_bytes: 0,
    measured: true,
    workloads: [
      {
        name: "example-render",
        bytes: 512,
        reserved_bytes: 0,
        activity: "active",
        uses: [{ owner: "child:43", epic_id: "example-app-42", changed: "shrunk" }],
        change: {
          owner: "coordinator",
          epic_id: "example-app-42",
          state: "pending",
          reason: "reconfigure",
          note: "note",
        },
      },
    ],
  };
  parse(worldSnapshotSchema, { ...base, gpus: [sampleGpu] });

  const [workload] = sampleGpu.workloads;
  for (const activity of ["idle", null]) {
    parse(worldSnapshotSchema, { ...base, gpus: [{ ...sampleGpu, workloads: [{ ...workload, activity }] }] });
  }
  for (const activity of ["busy", undefined]) {
    const workloads = [{ ...workload, activity }];
    expect(() => parse(worldSnapshotSchema, { ...base, gpus: [{ ...sampleGpu, workloads }] })).toThrow(
      "gpus[0].workloads[0].activity: ",
    );
  }
  for (const note of ["", " \n"]) {
    const workloads = [{ ...workload, change: { ...workload?.change, note } }];
    expect(() => parse(worldSnapshotSchema, { ...base, gpus: [{ ...sampleGpu, workloads }] })).toThrow(
      "gpus[0].workloads[0].change.note: ",
    );
  }

  expect(() =>
    parse(worldSnapshotSchema, { ...base, gpus: [{ ...sampleGpu, total_bytes: -1 }] }),
  ).toThrow("gpus[0].total_bytes: ");
  expect(() =>
    parse(worldSnapshotSchema, { ...base, gpus: [{ ...sampleGpu, used_bytes: -1 }] }),
  ).toThrow("gpus[0].used_bytes: ");
  expect(() =>
    parse(worldSnapshotSchema, { ...base, gpus: [{ ...sampleGpu, reserved_bytes: -1 }] }),
  ).toThrow("gpus[0].reserved_bytes: ");
  expect(() =>
    parse(worldSnapshotSchema, {
      ...base,
      gpus: [{ ...sampleGpu, workloads: [{ ...sampleGpu.workloads[0], bytes: -1 }] }],
    }),
  ).toThrow("gpus[0].workloads[0].bytes: ");
  expect(() =>
    parse(worldSnapshotSchema, {
      ...base,
      gpus: [{ ...sampleGpu, workloads: [{ ...sampleGpu.workloads[0], reserved_bytes: -1 }] }],
    }),
  ).toThrow("gpus[0].workloads[0].reserved_bytes: ");
  expect(() =>
    parse(worldSnapshotSchema, {
      ...base,
      gpus: [
        {
          ...sampleGpu,
          workloads: [
            {
              ...sampleGpu.workloads[0],
              uses: [{ owner: "child:43", epic_id: null, changed: "vanished" }],
            },
          ],
        },
      ],
    }),
  ).toThrow("gpus[0].workloads[0].uses[0].changed: ");
  expect(() =>
    parse(worldSnapshotSchema, {
      ...base,
      gpus: [
        {
          ...sampleGpu,
          workloads: [
            {
              ...sampleGpu.workloads[0],
              change: { ...sampleGpu.workloads[0]!.change, state: "waiting" },
            },
          ],
        },
      ],
    }),
  ).toThrow("gpus[0].workloads[0].change.state: ");
  expect(() =>
    parse(worldSnapshotSchema, {
      ...base,
      gpus: [
        {
          ...sampleGpu,
          workloads: [
            {
              ...sampleGpu.workloads[0],
              change: { ...sampleGpu.workloads[0]!.change, reason: "because" },
            },
          ],
        },
      ],
    }),
  ).toThrow("gpus[0].workloads[0].change.reason: ");
});

test("a patch may delete a node", () => {
  parse(epicEventSchema, event({ patch: { nodes: { "issue:43": null } } }));
});

test("unknown fields are accepted and kept", () => {
  expect(parse(epicEventSchema, event({ later: 1 }))).toHaveProperty("later", 1);
});

test("inferred types keep optional and nullable fields apart", () => {
  const seat: CouncilSeat = { seat: "a", model: "example/model" };
  expect(seat.vote).toBeUndefined();
  // @ts-expect-error `council` is nullable, so it must be present.
  const pr: Omit<HandoffPr, "ci" | "verification" | "backlog"> = { number: 1, url: "", head_sha: "" };
  expect(pr.council).toBeUndefined();
});

test("worldSnapshotSchema allows pools without times or usage, and unknown agent counts", async () => {
  const base = (await readJson(`${FIXTURES}/world.json`)) as Record<string, unknown>;
  const pool = {
    pool: "example",
    provider: "example",
    exhausted_at: null,
    retry_after: null,
    note: "",
    state: "available",
  };
  const usage = { used_percent: 0, window_minutes: 300, resets_at: "2026-01-05T13:15:00.000Z" };
  const accepts = (change: object) => parse(worldSnapshotSchema, { ...base, ...change });

  accepts({ quota: [pool, { ...pool, usage: [usage] }], agents: [] });
  accepts({ agents: [{ provider: "codex", running: null }] });
  expect(() => accepts({ agents: undefined })).toThrow("agents: ");
  expect(() => accepts({ agents: [{ provider: "other", running: 1 }] })).toThrow("agents[0].provider: ");
  expect(() => accepts({ agents: [{ provider: "codex" }] })).toThrow("agents[0].running: ");
  expect(() => accepts({ quota: [{ ...pool, state: "unknown" }] })).toThrow("quota[0].state: ");
  expect(() => accepts({ quota: [{ ...pool, usage: null }] })).toThrow("quota[0].usage: ");
  expect(() =>
    accepts({ quota: [{ ...pool, usage: [{ ...usage, resets_at: null }] }] }),
  ).toThrow("quota[0].usage[0].resets_at: ");
});
