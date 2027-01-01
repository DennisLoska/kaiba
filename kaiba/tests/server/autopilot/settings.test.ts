import { expect, test } from "bun:test";
import { parseChange, parseSettings } from "../../../server/autopilot/settings.ts";
import { type AutopilotSettings, DEFAULT_AUTOPILOT, MAX_FALLBACKS } from "../../../src/shared/autopilot.ts";

const settings: AutopilotSettings = {
  enabled: true,
  dry_run: true,
  limit_minutes: 10,
  decide: false,
  fallbacks: [{ provider: "claudeAgent", model: "example/model-1.5" }],
  paused_epics: ["example-app-42"],
};

test("takes valid settings and leaves out everything else", () => {
  expect(parseSettings(DEFAULT_AUTOPILOT)).toEqual(DEFAULT_AUTOPILOT);
  const fallbacks = settings.fallbacks.map((fallback) => ({ ...fallback, extra: 1 }));
  expect(parseSettings({ ...settings, fallbacks, extra: "x" })).toEqual(settings);
  expect(parseSettings({ ...settings, limit_minutes: 1_440 })?.limit_minutes).toBe(1_440);
});

test("needs every setting, each of its own kind and within its limits", () => {
  for (const name of Object.keys(settings)) {
    const { [name as keyof AutopilotSettings]: _, ...rest } = settings;
    expect(parseSettings(rest), name).toBeNull();
    expect(parseSettings({ ...settings, [name]: "yes" }), name).toBeNull();
  }
  const fallback = { provider: "claudeAgent", model: "example" };
  const bad: Partial<Record<keyof AutopilotSettings, unknown>>[] = [
    { limit_minutes: 9 },
    { limit_minutes: 1_441 },
    { limit_minutes: 60.5 },
    { fallbacks: [{ provider: "claudeAgent" }] },
    { fallbacks: ["claudeAgent"] },
    // No option of a program, and nothing that a shell reads.
    { fallbacks: [{ ...fallback, model: "--help" }] },
    { fallbacks: [{ ...fallback, model: "a b" }] },
    { fallbacks: [{ ...fallback, provider: "a;b" }] },
    { fallbacks: Array(MAX_FALLBACKS + 1).fill(fallback) },
    { paused_epics: ["../x"] },
    { paused_epics: [1] },
  ];
  for (const change of bad) expect(parseSettings({ ...settings, ...change }), JSON.stringify(change)).toBeNull();
  for (const value of [null, undefined, [], "x"]) expect(parseSettings(value)).toBeNull();
});

test("a change has some of them, and each one is checked", () => {
  expect(parseChange({ enabled: false, extra: 1 })).toEqual({ enabled: false });
  expect(parseChange(settings)).toEqual(settings);
  for (const value of [{}, { extra: 1 }, null, [], { enabled: false, limit_minutes: 9 }, { decide: undefined }]) {
    expect(parseChange(value), JSON.stringify(value)).toBeNull();
  }
});
