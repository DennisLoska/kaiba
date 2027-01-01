import {
  type AutopilotSettings,
  DEFAULT_AUTOPILOT,
  MAX_FALLBACKS,
  MAX_LIMIT_MINUTES,
  MAX_PAUSED_EPICS,
  MIN_LIMIT_MINUTES,
} from "../../src/shared/autopilot.ts";
import { EPIC_ID_PATTERN } from "../../src/shared/contracts.ts";
import { readPrivateFile, writePrivateFile } from "../ai/files.ts";
import { asRecord } from "../sessions/adapter.ts";

/** As in `PROVIDERS.md`, so neither can be an option of a program. */
const NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;

const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";
const isName = (value: unknown): value is string => typeof value === "string" && NAME.test(value);
const isEpicId = (value: unknown): value is string => typeof value === "string" && EPIC_ID_PATTERN.test(value);
const isLimit = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) >= MIN_LIMIT_MINUTES && Number(value) <= MAX_LIMIT_MINUTES;

/** The settings in `value` without anything else, or null unless every one of them is there and valid. */
export function parseSettings(value: unknown): AutopilotSettings | null {
  const settings = parseChange(value);
  return settings && SETTINGS.every((name) => settings[name] !== undefined) ? (settings as AutopilotSettings) : null;
}

const SETTINGS = Object.keys(DEFAULT_AUTOPILOT) as (keyof AutopilotSettings)[];

/** As `parseSettings`, for some of them. Null without any. */
export function parseChange(value: unknown): Partial<AutopilotSettings> | null {
  const given = asRecord(value) ?? {};
  const change: Partial<AutopilotSettings> = {};
  for (const name of SETTINGS) {
    if (!Object.hasOwn(given, name)) continue;
    const parsed = PARSERS[name](given[name]);
    if (parsed === null) return null;
    Object.assign(change, { [name]: parsed });
  }
  return Object.keys(change).length > 0 ? change : null;
}

const parseIf = <T>(is: (value: unknown) => value is T) => (value: unknown): T | null => (is(value) ? value : null);
const PARSERS: { readonly [Name in keyof AutopilotSettings]: (value: unknown) => AutopilotSettings[Name] | null } = {
  enabled: parseIf(isBoolean),
  dry_run: parseIf(isBoolean),
  decide: parseIf(isBoolean),
  limit_minutes: parseIf(isLimit),
  fallbacks: parseFallbacks,
  paused_epics: (value) =>
    Array.isArray(value) && value.length <= MAX_PAUSED_EPICS && value.every(isEpicId) ? value : null,
};

function parseFallbacks(fallbacks: unknown): AutopilotSettings["fallbacks"] | null {
  if (!Array.isArray(fallbacks) || fallbacks.length > MAX_FALLBACKS) return null;
  const routes = [];
  for (const fallback of fallbacks) {
    const { provider, model } = asRecord(fallback) ?? {};
    if (!isName(provider) || !isName(model)) return null;
    routes.push({ provider, model });
  }
  return routes;
}

/** The settings, and whether it has stopped by itself. */
export interface AutopilotMemory {
  readonly settings: AutopilotSettings;
  readonly paused_reason: string | null;
  /** The number of the last action before a user turned it on. Failures until then count no more. */
  readonly resumed_after: number;
}

const DEFAULT_MEMORY: AutopilotMemory = { settings: DEFAULT_AUTOPILOT, paused_reason: null, resumed_after: 0 };

/**
 * The memory in one file that only the user can read, or nowhere when `path` is null. Another server with
 * the same file can change it, so each `get` reads it: a user who turns it off means all of them.
 */
export function createMemory(path: string | null) {
  let inMemory = DEFAULT_MEMORY;
  let hasWarned = false;
  return {
    /** Without a valid file, it is off. */
    get(): AutopilotMemory {
      if (path === null) return inMemory;
      try {
        const text = readPrivateFile(path);
        const memory = text === null ? DEFAULT_MEMORY : parseMemory(text);
        hasWarned = false;
        return memory;
      } catch {
        // The reason could quote the file, so it is left out.
        if (!hasWarned) console.warn(`kaiba: ${path} is not readable, so the autopilot is off`);
        hasWarned = true;
        return DEFAULT_MEMORY;
      }
    },
    /** Throws when it cannot be stored, and nothing has changed then. */
    set(next: AutopilotMemory): void {
      if (path !== null) writePrivateFile(path, JSON.stringify(next));
      inMemory = next;
    },
  };
}

/** Throws for anything that `set` has not written. */
function parseMemory(text: string): AutopilotMemory {
  const { settings, paused_reason, resumed_after } = asRecord(JSON.parse(text)) ?? {};
  const parsed = parseSettings(settings);
  if (!parsed || !Number.isSafeInteger(resumed_after)) throw new Error("Not the settings of the autopilot");
  return {
    settings: parsed,
    paused_reason: typeof paused_reason === "string" ? paused_reason : null,
    resumed_after: Number(resumed_after),
  };
}
