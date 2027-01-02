import { randomUUID } from "node:crypto";
import type { Router } from "@pelen/kit/ai";
import type { AiRoute } from "@pelen/kit/chat";
import type { AiSettingsStore, StoredAiLadder } from "@pelen/kit/chat/server";
import { asRecord } from "../sessions/adapter.ts";
import { readPrivateFile, writePrivateFile } from "./files.ts";

const CAPABILITIES = ["chat", "embedding", "image", "transcription"] as const;
type Capability = (typeof CAPABILITIES)[number];

/** What the settings page saves. It never holds a key. */
interface Settings {
  ladders: Partial<Record<Capability, StoredAiLadder>>;
  disabled: readonly AiRoute[];
  /** The single models that Kaiba saved before kit 0.16.0, until they are part of a ladder. */
  old: Partial<Record<"chat" | "transcription", AiRoute>>;
}

const DEFAULTS: Settings = { ladders: {}, disabled: [], old: {} };
const NO_LADDER: StoredAiLadder = { revision: "0", routes: null };

/**
 * The settings in one file, or in memory when `path` is null. Every change reads the file, changes it
 * and writes it without a pause, so two requests at once cannot lose one of their changes. With a
 * `router`, a single model of an older Kaiba becomes the first step of its ladder, if the router takes it.
 */
export function createSettingsStore(path: string | null, router?: Router): AiSettingsStore<unknown> {
  let inMemory = DEFAULTS;
  let hasWarned = false;

  const load = (isChange: boolean): Settings => {
    if (path === null) return inMemory;
    try {
      const text = readPrivateFile(path);
      return text === null ? DEFAULTS : parseSettings(JSON.parse(text));
    } catch (error) {
      // An error of the system says nothing about the content, so a change could replace good settings.
      if (isChange && (error as NodeJS.ErrnoException).code !== undefined) {
        throw new Error(`${path} is not readable or a symlink, so the AI settings stay as they are`);
      }
      // The reason could quote the file, so it is left out.
      if (!hasWarned) console.warn(`kaiba: ${path} is not readable, so the AI settings are the defaults`);
      hasWarned = true;
      return DEFAULTS;
    }
  };
  const write = (next: Settings): void => {
    if (path !== null) {
      const { old, ...kept } = next;
      // An old choice stays in the file until a router has seen it.
      writePrivateFile(path, JSON.stringify(Object.keys(old).length > 0 ? { ...kept, old } : kept));
    }
    inMemory = next;
  };
  const ladder = (settings: Settings, capability: Capability) => settings.ladders[capability] ?? NO_LADDER;

  if (router) {
    const current = load(false);
    if (Object.keys(current.old).length > 0) {
      try {
        write(migrate(current, router));
      } catch {
        console.warn(`kaiba: ${path} could not be written, so the old choice of a model waits`);
      }
    }
  }

  return {
    readLadder: (_ctx, capability) => ladder(load(false), capability),
    saveLadder(_ctx, { capability, expectedRevision, routes }) {
      const current = load(true);
      if (ladder(current, capability).revision !== expectedRevision) return { ok: false };
      // Random, so a revision from before a lost file never matches by chance.
      const value = { revision: randomUUID(), routes: routes?.map(copyRoute) ?? null };
      // An old choice that still waits must not come before this newer one.
      const old = Object.fromEntries(Object.entries(current.old).filter(([name]) => name !== capability));
      write({ ...current, old, ladders: { ...current.ladders, [capability]: value } });
      return { ok: true, value };
    },
    listDisabledModels: () => load(false).disabled,
    setModelDisabled(_ctx, route, isDisabled) {
      const current = load(true);
      const others = current.disabled.filter((other) => !isSame(other, route));
      write({ ...current, disabled: isDisabled ? [...others, copyRoute(route)] : others });
    },
  };
}

/**
 * A choice that the router refuses is dropped, and the ladder stays. One that it takes goes in front of the
 * saved steps that it still takes, as one bad step would make the whole ladder invalid.
 */
function migrate(settings: Settings, router: Router): Settings {
  const ladders = { ...settings.ladders };
  const check = {
    chat: (routes: readonly AiRoute[]) => router.ladderSettings?.validateLadder(routes),
    transcription: (routes: readonly AiRoute[]) => router.capabilitySettings?.transcription.validateRoutes(routes),
  };
  const isTaken = (capability: "chat" | "transcription", routes: readonly AiRoute[]) => {
    try {
      check[capability](routes);
      return true;
    } catch {
      return false;
    }
  };
  for (const capability of ["chat", "transcription"] as const) {
    const first = settings.old[capability];
    if (!first) continue;
    if (!isTaken(capability, [first])) {
      console.warn(`kaiba: the saved model for ${capability} is no longer possible, so it is not kept`);
      continue;
    }
    const routes = [first];
    for (const route of ladders[capability]?.routes ?? []) {
      if (!isSame(route, first) && isTaken(capability, [...routes, route])) routes.push(route);
    }
    ladders[capability] = { revision: randomUUID(), routes };
  }
  return { ...settings, ladders, old: {} };
}

const copyRoute = ({ provider, model }: AiRoute): AiRoute => ({ provider, model });
const isSame = (a: AiRoute, b: AiRoute): boolean => a.provider === b.provider && a.model === b.model;

/** Throws for anything that Kaiba has not written, now or before kit 0.16.0. */
function parseSettings(value: unknown): Settings {
  const settings = asRecord(value);
  const ladders = asRecord(settings?.ladders ?? {});
  if (!settings || !ladders) throw new Error("Not the AI settings");
  const parsed: Settings["ladders"] = {};
  for (const capability of CAPABILITIES) {
    // Before, there was only the ladder of the chat.
    const stored = ladders[capability] ?? (capability === "chat" ? settings.ladder : undefined);
    if (stored !== undefined) parsed[capability] = parseLadder(stored);
  }
  const before = asRecord(settings.old ?? { chat: settings.override, transcription: settings.voice }) ?? {};
  const old: Settings["old"] = {};
  for (const capability of ["chat", "transcription"] as const) {
    const route = parseOptional(before[capability], parseRoute);
    if (route) old[capability] = route;
  }
  return { ladders: parsed, disabled: parseRoutes(settings.disabled ?? []), old };
}

function parseLadder(value: unknown): StoredAiLadder {
  const ladder = asRecord(value);
  if (typeof ladder?.revision !== "string") throw new Error("Not a ladder");
  return { revision: ladder.revision, routes: parseOptional(ladder.routes, parseRoutes) };
}

function parseOptional<T>(value: unknown, parse: (value: unknown) => T): T | null {
  return value === null || value === undefined ? null : parse(value);
}

function parseRoute(value: unknown): AiRoute {
  const route = asRecord(value);
  if (typeof route?.provider !== "string" || typeof route.model !== "string") throw new Error("Not a model");
  return { provider: route.provider, model: route.model };
}

function parseRoutes(value: unknown): AiRoute[] {
  if (!Array.isArray(value)) throw new Error("Not a list of models");
  return value.map(parseRoute);
}
