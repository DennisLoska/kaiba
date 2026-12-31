import { isRecord } from "../lib/util.ts";
import type { Point } from "./camera.ts";
import type { Orientation } from "./layout.ts";

/** Where the user put nodes, per layout, because each layout has its own coordinates. */
export type Placement = Record<string, Point>;
/**
 * The names are older than the layouts, and stay so that saved positions do: horizontal, the two
 * vertical columns of a phone, and the vertical rows of a wide screen.
 */
const LAYOUT_KEYS = ["lanes-right", "compact-down", "compact-rows"] as const;
export type LayoutKey = (typeof LAYOUT_KEYS)[number];
export type Placements = Partial<Record<LayoutKey, Placement>>;

export interface CanvasSettings {
  /** Missing until the user chooses: horizontal, but vertical on a phone. */
  orientation?: Orientation;
  animate: boolean;
  /** Whether nodes stand on the ground of their phase and wave. */
  lanes: boolean;
  /** Whether the live jobs show. Missing until the user chooses. */
  jobs?: boolean;
}
export const DEFAULT_SETTINGS: CanvasSettings = { animate: true, lanes: true };

const SETTINGS_KEY = "kaiba:canvas:settings";
const placementsKey = (epicId: string) => `kaiba:canvas:positions:${epicId}`;

export type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** The storage of the browser. Without it, for example in private mode, nothing is remembered. */
export function browserStore(): Store | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

export function loadPlacements(store: Store | undefined, epicId: string): Placements {
  const saved = read(store, placementsKey(epicId));
  const result: Placements = {};
  for (const key of LAYOUT_KEYS) {
    const placement = saved[key];
    if (!isRecord(placement)) continue;
    const points = Object.entries(placement).filter((entry): entry is [string, Point] => {
      const point = entry[1];
      return isRecord(point) && Number.isFinite(point.x) && Number.isFinite(point.y);
    });
    if (points.length === 0) continue;
    result[key] = Object.fromEntries(points.map(([id, { x, y }]) => [id, { x, y }]));
  }
  return result;
}

export function savePlacements(store: Store | undefined, epicId: string, all: Placements): void {
  const used = Object.values(all).some((placement) => Object.keys(placement).length > 0);
  write(store, placementsKey(epicId), used ? all : undefined);
}

export function loadSettings(store: Store | undefined): CanvasSettings {
  const saved = read(store, SETTINGS_KEY);
  const flag = (value: unknown, fallback: boolean) =>
    typeof value === "boolean" ? value : fallback;
  const { orientation, jobs } = saved;
  return {
    ...(orientation === "horizontal" || orientation === "vertical" ? { orientation } : {}),
    animate: flag(saved.animate, DEFAULT_SETTINGS.animate),
    lanes: flag(saved.lanes, DEFAULT_SETTINGS.lanes),
    ...(typeof jobs === "boolean" ? { jobs } : {}),
  };
}

export function saveSettings(store: Store | undefined, settings: CanvasSettings): void {
  write(store, SETTINGS_KEY, settings);
}

function read(store: Store | undefined, key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(store?.getItem(key) ?? "{}");
    return isRecord(value) ? value : {};
  } catch {
    // Someone else's data under this key, or storage that cannot be read.
    return {};
  }
}

function write(store: Store | undefined, key: string, value: object | undefined): void {
  try {
    if (value) store?.setItem(key, JSON.stringify(value));
    else store?.removeItem(key);
  } catch {
    // A full storage only costs the memory of this setting.
  }
}
