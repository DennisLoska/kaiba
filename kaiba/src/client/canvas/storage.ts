import type { Point } from "./camera.ts";
import type { Direction, LayoutMode, Orientation } from "./layout.ts";

/** Where the user put nodes, per layout, because each layout has its own coordinates. */
export type Placement = Record<string, Point>;
/** "down" is the two columns of a phone, and "rows" is the vertical layout of a wide screen. */
export type LayoutKey = `${LayoutMode}-${Direction | "rows"}`;
export type Placements = Partial<Record<LayoutKey, Placement>>;

export interface CanvasSettings {
  mode: LayoutMode;
  /** Missing until the user chooses: horizontal, but top to bottom on a phone. */
  orientation?: Orientation;
  animate: boolean;
  /** Whether nodes stand on the ground of their phase and wave. */
  lanes: boolean;
}
export const DEFAULT_SETTINGS: CanvasSettings = { mode: "lanes", animate: true, lanes: true };

const LAYOUT_KEYS: LayoutKey[] = [
  "lanes-right",
  "lanes-down",
  "lanes-rows",
  "compact-right",
  "compact-down",
  "compact-rows",
];
const SETTINGS_KEY = "kaiba:canvas:settings";
const placementsKey = (epicId: string) => `kaiba:canvas:positions:${epicId}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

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
    if (!isObject(placement)) continue;
    const points = Object.entries(placement).filter((entry): entry is [string, Point] => {
      const point = entry[1];
      return isObject(point) && Number.isFinite(point.x) && Number.isFinite(point.y);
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
  const { orientation } = saved;
  return {
    ...(orientation === "horizontal" || orientation === "vertical" ? { orientation } : {}),
    mode: saved.mode === "compact" ? "compact" : "lanes",
    animate: flag(saved.animate, DEFAULT_SETTINGS.animate),
    lanes: flag(saved.lanes, DEFAULT_SETTINGS.lanes),
  };
}

export function saveSettings(store: Store | undefined, settings: CanvasSettings): void {
  write(store, SETTINGS_KEY, settings);
}

function read(store: Store | undefined, key: string): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(store?.getItem(key) ?? "{}");
    return isObject(value) ? value : {};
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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
