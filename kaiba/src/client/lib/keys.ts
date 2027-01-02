/** The keys of Vim in the lists of Kaiba, and the few that work anywhere. */
export interface KeyPress {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat?: boolean;
}

export type Motion = "down" | "up" | "first" | "last" | "half-down" | "half-up" | "collapse" | "expand";

const PLAIN: Readonly<Record<string, Motion>> = {
  j: "down",
  ArrowDown: "down",
  k: "up",
  ArrowUp: "up",
  h: "collapse",
  ArrowLeft: "collapse",
  l: "expand",
  ArrowRight: "expand",
};
const WITH_CTRL: Readonly<Record<string, Motion>> = { n: "down", p: "up", d: "half-down", u: "half-up" };

/** How long the second "g" of "gg" can take. */
const PAIR_MS = 800;

/** Keeps the first "g" of "gg". `undefined`: not a motion. "pending": the first g. */
export function createMotions(now: () => number = Date.now): (press: KeyPress) => Motion | "pending" | undefined {
  let firstG: number | undefined;
  return ({ key, ctrlKey, metaKey, altKey, shiftKey }) => {
    // Whatever comes in between, the pair starts over.
    const pending = firstG;
    firstG = undefined;
    if (metaKey || altKey) return undefined;
    if (ctrlKey) return shiftKey ? undefined : WITH_CTRL[key];
    if (key === "G") return "last";
    if (shiftKey) return undefined;
    if (key !== "g") return Object.hasOwn(PLAIN, key) ? PLAIN[key] : undefined;
    const time = now();
    if (pending !== undefined && time - pending <= PAIR_MS) return "first";
    firstG = time;
    return "pending";
  };
}

export type Shortcut = "fullscreen" | "help" | "sidebar";

export function shortcutOf({ key, ctrlKey, metaKey, altKey, shiftKey, repeat }: KeyPress): Shortcut | undefined {
  if (repeat || ctrlKey || metaKey || altKey) return undefined;
  // On most keyboards "?" takes the shift key, and on some it does not.
  if (key === "?") return "help";
  if (shiftKey) return undefined;
  return key === "f" ? "fullscreen" : key === "e" ? "sidebar" : undefined;
}

/** Where a motion leads in a list of `count` rows, from `at` (-1: nowhere yet). `page` is the rows of half a page. */
export function moveIn(motion: Motion, at: number, count: number, page: number): number | undefined {
  if (count <= 0 || motion === "collapse" || motion === "expand") return undefined;
  if (motion === "first") return 0;
  if (motion === "last") return count - 1;
  if (at < 0) return motion === "down" || motion === "half-down" ? 0 : count - 1;
  const step = { down: 1, up: -1, "half-down": page, "half-up": -page }[motion];
  return Math.min(count - 1, Math.max(0, at + step));
}

const TYPING =
  'input, textarea, select, dialog, [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"], [role="textbox"]';

/**
 * Whether the keys belong to `target` itself: one types there, or it is a dialog or a menu. A list that is
 * `within` such a dialog, as the epics in their sheet, still has its keys.
 */
export function isTyping(target: EventTarget | null, within?: Element): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  const taker = target.closest(TYPING);
  return taker !== null && !(within && taker.contains(within));
}

/** The rows of half a page, in a scroller of `height` with rows of `row` pixels. */
export const halfPage = (height: number, row: number): number => Math.max(1, Math.floor(height / 2 / Math.max(row, 1)));

/** Gives a row of a list the focus, and brings it into sight. */
export function focusRow(row: HTMLElement): void {
  row.focus({ preventScroll: true });
  row.scrollIntoView({ block: "nearest" });
}
