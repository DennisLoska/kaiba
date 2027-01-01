import { describe, expect, test } from "bun:test";
import { NO_MICROPHONE, type VoiceFacts, voicePlan, voiceProblem } from "../../../../src/client/chat/voice/plan.ts";

const ALL: VoiceFacts = {
  choice: "auto",
  hasMicrophone: true,
  canTranscribe: true,
  model: "installed",
  hasBrowserSpeech: true,
  hasConsent: true,
};
const plan = (facts: Partial<VoiceFacts>) => voicePlan({ ...ALL, ...facts });

describe("who turns speech into text", () => {
  test("a provider first, then the model on this device, then the browser", () => {
    expect(plan({})).toEqual({ kind: "ready", mode: "provider" });
    expect(plan({ canTranscribe: false })).toEqual({ kind: "ready", mode: "local" });
    expect(plan({ canTranscribe: false, model: "missing" })).toEqual({ kind: "ready", mode: "browser" });
  });

  test("the choice of the user wins, as long as it works", () => {
    expect(plan({ choice: "browser" })).toEqual({ kind: "ready", mode: "browser" });
    expect(plan({ choice: "local" })).toEqual({ kind: "ready", mode: "local" });
    expect(plan({ choice: "provider", canTranscribe: false })).toEqual({ kind: "ready", mode: "local" });
  });

  test("who wants a provider never gets the vendor of the browser without a question", () => {
    expect(plan({ choice: "provider", canTranscribe: false, model: "missing" })).toEqual({
      kind: "setup",
      local: true,
      browser: true,
    });
  });

  test("neither a download nor the browser without a yes", () => {
    const facts = { canTranscribe: false, model: "missing", hasConsent: false } as const;
    expect(plan(facts)).toEqual({ kind: "setup", local: true, browser: true });
    expect(plan({ ...facts, hasBrowserSpeech: false })).toEqual({ kind: "setup", local: true, browser: false });
    expect(plan({ ...facts, model: "impossible" })).toEqual({ kind: "setup", local: false, browser: true });
  });

  test("who wants it on this device never sends it elsewhere", () => {
    expect(plan({ choice: "local", model: "missing" })).toEqual({ kind: "setup", local: true, browser: false });
    expect(plan({ choice: "local", model: "impossible" }).kind).toBe("off");
  });

  test("without any way, it says why", () => {
    expect(plan({ hasMicrophone: false })).toEqual({ kind: "off", reason: NO_MICROPHONE });
    expect(plan({ canTranscribe: false, model: "impossible", hasBrowserSpeech: false }).kind).toBe("off");
  });
});

test("a problem says what the user can do", () => {
  const named = (name: string) => voiceProblem("raw", new DOMException("raw", name));
  expect(named("NotAllowedError")).toStartWith("The microphone is blocked.");
  expect(voiceProblem("raw", { error: "not-allowed" })).toBe(named("NotAllowedError"));
  expect(named("NotFoundError")).toStartWith("There is no microphone.");
  expect(named("NotReadableError")).toBe("Another program uses the microphone.");
  expect(voiceProblem("The provider said no", new Error("x"))).toBe("The provider said no");
  expect(voiceProblem("The provider said no", undefined)).toBe("The provider said no");
});
