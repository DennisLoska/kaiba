import { describe, expect, test } from "bun:test";
import { agentsAtWork, waitedOn, waitInWords } from "../../../src/client/lib/waits.ts";
import { WAIT_KINDS } from "../../../src/shared/waits.ts";
import { later, wait } from "../waits.ts";

const nameOf = (id: string) => (id === "issue:44" ? "#44 Sync engine" : undefined);

describe("what a node waits for", () => {
  test("is the detail, then the node, then a word for the kind", () => {
    expect(waitedOn(wait(), nameOf)).toBe("Council round 2");
    expect(waitedOn(wait({ target: "issue:44" }), nameOf)).toBe("Council round 2");
    expect(waitedOn(wait({ detail: null, target: "issue:44" }), nameOf)).toBe("#44 Sync engine");
    expect(waitedOn(wait({ detail: null, target: "issue:9" }), nameOf)).toBe("another agent");
  });

  test("names the kind, where the detail alone would not say it", () => {
    expect(waitedOn(wait({ on: "ci", detail: "#554" }), nameOf)).toBe("CI: #554");
    expect(waitedOn(wait({ on: "ci", detail: null }), nameOf)).toBe("CI");
    expect(waitedOn(wait({ on: "lease", detail: "emulators" }), nameOf)).toBe("a lease: Android emulators");
    expect(waitedOn(wait({ on: "lease", detail: "example-app" }), nameOf)).toBe("a lease: example-app");
    expect(waitedOn(wait({ on: "gpu", detail: "comfyui" }), nameOf)).toBe("the GPU: comfyui");
    expect(waitedOn(wait({ on: "user", detail: null }), nameOf)).toBe("your answer");
  });

  test("has words for every kind", () => {
    for (const on of WAIT_KINDS) {
      expect(waitedOn(wait({ on, detail: null }), nameOf)).not.toBe("");
    }
  });
});

test("who works on it", () => {
  expect(agentsAtWork(0)).toBeUndefined();
  expect(agentsAtWork(1)).toBe("1 agent working");
  expect(agentsAtWork(3)).toBe("3 agents working");
});

test("the label of a card says for what, how long, the level and who works", () => {
  expect(waitInWords(wait(), later(25), nameOf)).toBe("waits for Council round 2 for 25m");
  expect(waitInWords(wait({ level: "warning", agents: 2 }), later(65), nameOf)).toBe(
    "waits for Council round 2 for 1h 05m, long wait, 2 agents working",
  );
  expect(waitInWords(wait({ level: "stuck" }), later(125), nameOf)).toBe(
    "waits for Council round 2 for 2h 05m, stuck",
  );
});
