export type Arrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

const ARROWS = new Map<string, Arrow>([
  ["ArrowUp", "ArrowUp"],
  ["ArrowDown", "ArrowDown"],
  ["ArrowLeft", "ArrowLeft"],
  ["ArrowRight", "ArrowRight"],
  ["h", "ArrowLeft"],
  ["j", "ArrowDown"],
  ["k", "ArrowUp"],
  ["l", "ArrowRight"],
]);

/** The arrow that a key stands for: itself, or h, j, k and l as in Vim, also in upper case. */
export function arrowOf(key: string): Arrow | undefined {
  return ARROWS.get(key) ?? ARROWS.get(key.length === 1 ? key.toLowerCase() : "");
}

/** The same for a whole key press. On a Mac, Alt turns the letters into other characters. */
export function arrowOfPress({
  key,
  code,
  altKey,
}: Pick<KeyboardEvent, "key" | "code" | "altKey">): Arrow | undefined {
  const isLetter = altKey && code.startsWith("Key");
  return arrowOf(key) ?? (isLetter ? arrowOf(code.slice("Key".length)) : undefined);
}

/** Whether a key belongs to `focus` itself, because one can type there or because it is a dialog. */
export function takesKeys(focus: Element): boolean {
  if (focus instanceof HTMLElement && focus.isContentEditable) return true;
  return focus.closest('input, textarea, select, dialog, [role="dialog"]') !== null;
}

/**
 * Whether a modal dialog is open, which keeps the keys to itself, also when the body has the focus.
 * The dialogs of the kit are not modal for the browser. They hide the page behind them instead.
 */
export const isBehindModal = (page: Element | undefined): boolean =>
  document.querySelector("dialog:modal") !== null ||
  (page?.closest('[inert], [aria-hidden="true"]') ?? null) !== null;
