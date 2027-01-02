import { clamp } from "../canvas/camera.ts";
import { read, type Store, write } from "../canvas/storage.ts";
import type { NodeView } from "./view.ts";

/** In pixels, per view, as far as the user chose one. */
export type Widths = Partial<Record<NodeView, number>>;

export const NARROWEST = 320;
/** Longer lines of a chat are hard to read. */
const WIDEST = 768;
/** What stays free of the page, so the chosen card fits next to the panel. */
const FREE = 300;
/** Facts need less room than a conversation. */
const USUAL: Record<NodeView, number> = { overview: 376, chat: 576 };

const KEY = "kaiba:node-panel:widths";

/** The widest that the panel can be in a page that is `space` wide. */
export const widestIn = (space: number): number => clamp(space - FREE, NARROWEST, WIDEST);

/** The width of the panel: as the user wants it, but never more than the page can spare. */
export const fitWidth = (wanted: number | undefined, view: NodeView, space: number): number =>
  Math.round(clamp(wanted ?? USUAL[view], NARROWEST, widestIn(space)));

export function loadWidths(store: Store | undefined): Widths {
  const saved = read(store, KEY);
  const widths: Widths = {};
  for (const view of ["overview", "chat"] as const) {
    const width = saved[view];
    if (typeof width === "number" && Number.isFinite(width)) widths[view] = width;
  }
  return widths;
}

export const saveWidths = (store: Store | undefined, widths: Widths): void => write(store, KEY, widths);
