import { randomUUID } from "node:crypto";
import type { AiModelOverride, AiVoiceOverride } from "@pelen/kit/chat";
import type { AiDisabledModelStore, AiLadderStore, StoredAiLadder } from "@pelen/kit/chat/server";
import { asRecord } from "../sessions/adapter.ts";
import { readPrivateFile, writePrivateFile } from "./files.ts";

/** What the settings page saves. It never holds a key. */
interface Settings {
  override: AiModelOverride | null;
  voice: AiVoiceOverride | null;
  ladder: StoredAiLadder;
  disabled: readonly AiModelOverride[];
}

const DEFAULTS: Settings = {
  override: null,
  voice: null,
  ladder: { revision: "0", routes: null },
  disabled: [],
};

export interface SettingsStore {
  getOverride(): AiModelOverride | null;
  setOverride(route: AiModelOverride | null): void;
  getVoice(): AiVoiceOverride | null;
  setVoice(route: AiVoiceOverride | null): void;
  readonly ladder: AiLadderStore<unknown>;
  readonly models: AiDisabledModelStore<unknown>;
}

/**
 * The settings in one file, or in memory when `path` is null. Every change reads the file, changes it
 * and writes it without a pause, so two requests at once cannot lose one of their changes.
 */
export function createSettingsStore(path: string | null): SettingsStore {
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
  const read = () => load(false);
  const change = (update: (current: Settings) => Partial<Settings>): void => {
    const current = load(true);
    const next = { ...current, ...update(current) };
    if (path !== null) writePrivateFile(path, JSON.stringify(next));
    inMemory = next;
  };

  return {
    getOverride: () => read().override,
    setOverride: (route) => change(() => ({ override: route && copyRoute(route) })),
    getVoice: () => read().voice,
    setVoice: (route) => change(() => ({ voice: route && copyRoute(route) })),
    ladder: {
      read: () => read().ladder,
      compareAndSet(_ctx, { expectedRevision, routes }) {
        if (load(true).ladder.revision !== expectedRevision) return { ok: false };
        // Random, so a revision from before a lost file never matches by chance.
        const value = { revision: randomUUID(), routes: routes?.map(copyRoute) ?? null };
        change(() => ({ ladder: value }));
        return { ok: true, value };
      },
    },
    models: {
      list: () => read().disabled,
      setDisabled(_ctx, route, disabled) {
        change((current) => {
          const others = current.disabled.filter(
            ({ provider, model }) => provider !== route.provider || model !== route.model,
          );
          return { disabled: disabled ? [...others, copyRoute(route)] : others };
        });
      },
    },
  };
}

const copyRoute = ({ provider, model }: AiModelOverride): AiModelOverride => ({ provider, model });

/** Throws for anything that this store has not written. */
function parseSettings(value: unknown): Settings {
  const settings = asRecord(value);
  const ladder = asRecord(settings?.ladder ?? DEFAULTS.ladder);
  if (!settings || !ladder || typeof ladder.revision !== "string") throw new Error("Not the AI settings");
  return {
    override: parseOptional(settings.override, parseRoute),
    voice: parseOptional(settings.voice, parseRoute),
    ladder: { revision: ladder.revision, routes: parseOptional(ladder.routes, parseRoutes) },
    disabled: parseRoutes(settings.disabled ?? []),
  };
}

function parseOptional<T>(value: unknown, parse: (value: unknown) => T): T | null {
  return value === null || value === undefined ? null : parse(value);
}

function parseRoute(value: unknown): AiModelOverride {
  const route = asRecord(value);
  if (typeof route?.provider !== "string" || typeof route.model !== "string") throw new Error("Not a model");
  return { provider: route.provider, model: route.model };
}

function parseRoutes(value: unknown): AiModelOverride[] {
  if (!Array.isArray(value)) throw new Error("Not a list of models");
  return value.map(parseRoute);
}
