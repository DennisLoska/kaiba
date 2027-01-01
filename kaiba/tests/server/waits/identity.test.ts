import { describe, expect, test } from "bun:test";
import { deriveWaits } from "../../../server/waits/derive.ts";
import { type GpuNames, gpuWaits } from "../../../server/waits/gpu.ts";
import { EpicLog } from "../../../server/waits/log.ts";
import type { GpuClaim, WorldWait } from "../../../src/shared/contracts.ts";
import type { WaitMessage } from "../../../src/shared/waits.ts";
import { at, type Draft, EPIC, history, iso, patch43, stateOf } from "./helpers.ts";

/** One way to say what `issue:43` waits for: an event, or a claim or a wait at the gate from that minute on. */
type Step = Draft | { claim: string; minutes?: number } | { gate: string };

const [A, B] = ["a".repeat(40), "b".repeat(40)];
const names = (waits_on: unknown): Draft => ({ actor: "child:43", summary: "Going on", data: { waits_on } });
const says = (summary: string): Draft => ({ actor: "child:43", summary });
const shows = (activity: string): Draft => ({ patch: patch43({ activity }) });
const checks = (ci: object): Draft => ({ actor: "ci", patch: patch43({ ci }) });
const council = (round: number, verdict: string | null = null): Draft => ({ patch: patch43({ council: { round, verdict } }) });
const status = (value: string): Draft => ({ patch: patch43({ status: value }) });
const claims = (pool = "0000:01:00.0"): Step => ({ claim: pool });
const asks = (pool = "0000:01:00.0"): Step => ({ gate: pool });
const finishes: Draft = { kind: "child.finished", actor: "child:43", summary: "Done" };
const FREE: Draft = says("Going on with the work");

/** Every way in which a source can say the same wait. */
const FAMILIES: Readonly<Record<string, Readonly<Record<string, Step>>>> = {
  ci: {
    named: names({ kind: "ci" }),
    "named with a node": names({ kind: "ci", node: "issue:44" }),
    text: says("Still waiting for CI"),
    activity: shows("Waiting for the checks"),
    state: checks({ state: "pending" }),
    "state of a commit": checks({ state: "pending", head_sha: A }),
  },
  council: {
    named: names({ kind: "child" }),
    "named with a node that is not there": names({ kind: "child", node: "issue:99" }),
    council: council(1),
  },
  "another node": {
    named: names({ kind: "child", node: "issue:44" }),
    "named without the node": names({ kind: "child" }),
    text: says("Waiting for #44"),
    activity: shows("Waiting for #44"),
  },
  lease: {
    named: names({ kind: "lease", class: "emulators" }),
    "named without the class": names({ kind: "lease" }),
    text: says("Waiting for an emulator"),
    "text without the class": says("Waiting for a lease"),
    activity: shows("Waiting for an emulator"),
  },
  gpu: {
    named: names({ kind: "gpu" }),
    text: says("Waiting for the GPU"),
    activity: shows("Waiting for the GPU"),
    claim: claims(),
    "claim on another card": claims("0000:02:00.0"),
    "wait at the gate": asks(),
  },
  coordinator: { named: names({ kind: "coordinator" }), finished: finishes },
  unknown: { named: names({ kind: "unknown" }), status: status("waiting") },
};

const makeClaim = (pool: string, from: number, until: number): GpuClaim => ({
  v: 1,
  type: "change",
  pool,
  target: "example-render",
  owner: "child:43",
  epic_id: EPIC,
  state: "pending",
  reason: "no-room",
  note: "Needs room",
  acquired_at: iso(from),
  renewed_at: iso(from),
  expires_at: iso(until),
});

const makeGateWait = (pool: string, from: number, until: number): WorldWait => ({
  id: "a".repeat(32),
  owner: "child:43",
  epic_id: EPIC,
  resource: { kind: "gpu", type: "use", pool, target: "example-render", need_bytes: null },
  reason: "no-room",
  blocked_by: [],
  deadlock: null,
  since: iso(from),
  asked_at: iso(from),
  expires_at: iso(until),
});

interface Options {
  /** How many minutes a claim or a wait at the gate lasts. Each step takes ten. */
  claimMinutes?: number;
  /** Whether the wait gets a message after the first step. */
  isMessaged?: boolean;
  /** Whether Kaiba looks between the steps, and not only after the first one and at the end. */
  isWatched?: boolean;
}

/** The ID of the wait after each step. Each look knows only what the database has, as after a restart. */
function idsOf(steps: readonly Step[], { claimMinutes = 1000, isMessaged = false, isWatched = true }: Options = {}) {
  const messages: WaitMessage[] = [];
  const stored: GpuNames[number][] = [];
  const held: GpuClaim[] = [];
  const asked: WorldWait[] = [];
  const drafts: Draft[] = [];
  const ids: (string | undefined)[] = [];
  for (const [index, step] of steps.entries()) {
    const min = (index + 1) * 10;
    if ("claim" in step) held.push(makeClaim(step.claim, min, min + (step.minutes ?? claimMinutes)));
    else if ("gate" in step) asked.push(makeGateWait(step.gate, min, min + claimMinutes));
    else drafts.push({ ...step, min });
    if (!isWatched && index > 0 && index < steps.length - 1) continue;

    const events = history(...drafts);
    const state = stateOf(events);
    const log = new EpicLog();
    for (const event of events) log.apply(event);
    const now = at(min + 2);
    const waits = asked.filter(({ expires_at }) => Date.parse(expires_at) > now);
    const gpu = gpuWaits({ state, log, claims: held, waits, now, messages, names: stored });
    for (const [node, { id, parts }] of gpu) {
      for (const name of parts) if (name !== id) stored.push({ node, name, wait_id: id });
    }
    const input = { state, log, gpu, claims: held, waits, leases: [], readings: new Map(), floors: new Map() };
    const found = deriveWaits({ ...input, now, limits: { warnMs: 1, stuckMs: 2 } });
    const id = found.find(({ node, isWait }) => node === "issue:43" && isWait)?.id;
    ids.push(id);
    if (isMessaged && index === 0 && id) {
      messages.push({ node: "issue:43", wait_id: id, sent_at: iso(min + 3) } as WaitMessage);
    }
  }
  return ids;
}

const sequences = <T>(items: readonly T[], length: number): T[][] =>
  length === 0 ? [[]] : sequences(items, length - 1).flatMap((start) => items.map((item) => [...start, item]));

describe("one wait has one ID, whatever says it,", () => {
  for (const [family, sources] of Object.entries(FAMILIES)) {
    const all = [3, 4].flatMap((length) => sequences(Object.entries(sources), length));

    test(`for ${family}, in all ${all.length} sequences of ${Object.keys(sources).length} sources`, () => {
      for (const sequence of all) {
        const ids = idsOf(sequence.map(([, step]) => step));
        expect(ids[0], sequence.map(([name]) => name).join(", ")).toBeString();
        expect(new Set(ids).size, `${sequence.map(([name]) => name).join(", ")}: ${ids.join(", ")}`).toBe(1);
      }
    });
  }

  test("also below a wait that counts more", () => {
    // The council is over, and the checks of the same commit have been running all the time.
    const steps = [checks({ state: "pending", head_sha: A }), council(1), says("Waiting for CI"), council(1, "PASS")];
    expect(idsOf(steps)).toEqual(["event:2", "event:3", "event:3", "event:2"]);
    const other = [names({ kind: "ci" }), shows("Waiting for #44"), FREE];
    expect(idsOf(other).slice(0, 2)).toEqual(["event:2", "event:2"]);
    const back = [says("Waiting for CI"), shows("Waiting for #44"), { patch: patch43({ activity: null }) }];
    expect(idsOf(back)).toEqual(["event:2", "event:3", "event:2"]);
  });

  test("also when it is said less exactly next to another wait of this kind", () => {
    const steps = [names({ kind: "child", node: "issue:44" }), council(1), names({ kind: "child" })];
    expect(idsOf(steps)).toEqual(["event:2", "event:2", "event:2"]);
    // The council counts more than a text, so the agent could get its message about that one.
    const below = [says("Waiting for #44"), council(1), names({ kind: "child" })];
    expect(idsOf(below)).toEqual(["event:2", "event:3", "event:3"]);
  });

  test("also when only the claim is left, or the next words come while it is there", () => {
    const word = says("Waiting for the GPU");
    expect(idsOf([word, claims(), FREE, FREE, word])).toEqual(Array.from({ length: 5 }, () => "event:2"));
    // Kaiba only sees the claim after the agent has stopped to say so.
    expect(idsOf([word, claims(), FREE, FREE], { isWatched: false })).toEqual(["event:2", "event:2"]);
    const ids = idsOf([claims(), word, FREE, word, FREE]);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toStartWith("gpu:");
  });

  test("also when the gate takes the pending claim away to end a circle", () => {
    // The claim of step 2 is over at step 3, and the agent still waits.
    for (const steps of [[asks(), { claim: "0000:01:00.0", minutes: 5 }], [{ claim: "0000:01:00.0", minutes: 15 }, asks()]]) {
      const ids = idsOf([...steps, FREE, FREE]);
      expect(new Set(ids).size).toBe(1);
      expect(ids[0]).toStartWith("gpu:");
    }
  });

  describe("and for a graphics card after its claim has expired", () => {
    const said = ["named", "text", "activity"] as const;
    const gpu = FAMILIES.gpu as Record<string, Step>;
    const words = said.map((name) => gpu[name] as Step);

    test("when a source says it while the claim is there", () => {
      for (const word of words) {
        // Claims of 15 minutes: the second step still sees the first one, and the third does not.
        for (const steps of [
          [claims(), word, word],
          [word, claims(), word, word],
          [claims(), word, claims(), word],
          [asks(), word, word],
          [word, asks(), word, word],
          [asks(), claims(), word, word],
          [claims(), asks(), word, word],
        ]) {
          for (const isMessaged of [true, false]) {
            expect(new Set(idsOf(steps, { claimMinutes: 15, isMessaged })).size).toBe(1);
          }
        }
      }
    });

    test("when the agent says it only in its answer to the message", () => {
      // The claim ends after the message, and before the answer.
      for (const answer of [...words, claims()]) {
        const ids = idsOf([claims(), answer, ...words], { claimMinutes: 5, isMessaged: true });
        expect(new Set(ids).size).toBe(1);
        expect(ids[0]).toStartWith("gpu:");
      }
    });

    test("when Kaiba did not run in between", () => {
      for (const word of words) {
        const ids = idsOf([claims(), word, word, word], { claimMinutes: 5, isMessaged: true, isWatched: false });
        expect(new Set(ids).size).toBe(1);
      }
    });
  });
});

describe("another wait has another ID:", () => {
  const ci = (head_sha: string, state = "pending") => checks({ state, head_sha });

  test.each<[string, Step[]]>([
    ["checks of another commit", [ci(A), ci(B)]],
    ["checks of another commit, which the agent waits for all the time", [names({ kind: "ci" }), ci(A), ci(B)]],
    ["checks of another commit, in its words", [says("Waiting for CI"), ci(A), ci(A, "failed"), ci(B)]],
    ["another round", [council(1), council(2)]],
    ["another round, which the agent waits for all the time", [names({ kind: "child" }), council(1), council(1, "FAIL"), council(2)]],
    ["another node", [names({ kind: "child", node: "issue:44" }), council(1), names({ kind: "ci" })]],
    ["a node and then a council", [says("Waiting for #44"), council(1), FREE]],
    ["another lease", [says("Waiting for an emulator"), says("Waiting for a lease"), says("Waiting for the release lease")]],
    ["the same checks after the agent went on", [says("Waiting for CI"), FREE, says("Waiting for CI")]],
    ["the same checks, which ran again", [ci(A), ci(A, "passed"), ci(A)]],
    ["a card after the agent went on", [says("Waiting for the GPU"), FREE, says("Waiting for the GPU")]],
    ["a card after its activity was another one", [shows("Waiting for the GPU"), shows("Rendering"), shows("Waiting for the GPU")]],
    ["a card after a new launch", [says("Waiting for the GPU"), { kind: "child.launched", node: "issue:43" }, claims()]],
  ])("%s", (_what, steps) => {
    for (const isMessaged of [true, false]) {
      const ids = idsOf(steps, { isMessaged });
      expect(ids[0]).toBeString();
      expect(ids.at(-1)).toBeString();
      expect(ids.at(-1)).not.toBe(ids[0]);
    }
  });

  test("a claim after the last one has ended and the agent went on", () => {
    const ids = idsOf([claims(), FREE, claims()], { claimMinutes: 5, isMessaged: true });
    expect(ids[2]).toStartWith("gpu:");
    expect(ids[2]).not.toBe(ids[0]);
  });
});
