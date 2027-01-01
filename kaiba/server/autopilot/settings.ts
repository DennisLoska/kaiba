import {
  type AutopilotSettings,
  MAX_FALLBACKS,
  MAX_LIMIT_MINUTES,
  MAX_PAUSED_EPICS,
  MIN_LIMIT_MINUTES,
} from "../../src/shared/autopilot.ts";
import { EPIC_ID_PATTERN } from "../../src/shared/contracts.ts";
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
