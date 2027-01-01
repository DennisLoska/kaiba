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
  const { enabled, dry_run, limit_minutes, decide, fallbacks, paused_epics } = asRecord(value) ?? {};
  if (!isBoolean(enabled) || !isBoolean(dry_run) || !isBoolean(decide) || !isLimit(limit_minutes)) return null;
  if (!Array.isArray(fallbacks) || fallbacks.length > MAX_FALLBACKS) return null;
  if (!Array.isArray(paused_epics) || paused_epics.length > MAX_PAUSED_EPICS) return null;
  if (!paused_epics.every(isEpicId)) return null;
  const routes = [];
  for (const fallback of fallbacks) {
    const { provider, model } = asRecord(fallback) ?? {};
    if (!isName(provider) || !isName(model)) return null;
    routes.push({ provider, model });
  }
  return { enabled, dry_run, limit_minutes, decide, fallbacks: routes, paused_epics };
}

/** The settings, and whether it has stopped by itself. */
export interface AutopilotMemory {
  readonly settings: AutopilotSettings;
  readonly paused_reason: string | null;
  /** The number of the last action before a user turned it on. Failures until then count no more. */
  readonly resumed_after: number;
}

const DEFAULT_MEMORY: AutopilotMemory = { settings: DEFAULT_AUTOPILOT, paused_reason: null, resumed_after: 0 };

/** The memory in one file that only the user can read, or nowhere when `path` is null. */
export function createMemory(path: string | null) {
  let memory = path === null ? DEFAULT_MEMORY : load(path);
  return {
    get: (): AutopilotMemory => memory,
    /** Throws when it cannot be stored, and nothing has changed then. */
    set(next: AutopilotMemory): void {
      if (path !== null) writePrivateFile(path, JSON.stringify(next));
      memory = next;
    },
  };
}

/** Without a valid file, it is off. */
function load(path: string): AutopilotMemory {
  try {
    const text = readPrivateFile(path);
    if (text === null) return DEFAULT_MEMORY;
    const { settings, paused_reason, resumed_after } = asRecord(JSON.parse(text)) ?? {};
    const parsed = parseSettings(settings);
    if (!parsed || !Number.isSafeInteger(resumed_after)) throw new Error("Not the settings of the autopilot");
    return {
      settings: parsed,
      paused_reason: typeof paused_reason === "string" ? paused_reason : null,
      resumed_after: Number(resumed_after),
    };
  } catch {
    // The reason could quote the file, so it is left out.
    console.warn(`kaiba: ${path} is not readable, so the autopilot is off`);
    return DEFAULT_MEMORY;
  }
}
