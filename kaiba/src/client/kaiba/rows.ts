import { focusRow } from "../lib/keys.ts";

/** What a fold hides is in the page, but not for the focus and the keys. */
export const shownRows = (root: ParentNode, selector = "[data-stop]"): HTMLElement[] =>
  [...root.querySelectorAll<HTMLElement>(selector)].filter((row) => !row.closest(".fold:not([data-open])"));

/** The row of the page in a list of epics: its agent, or else its epic, or else the first one. */
export const currentRow = (root: ParentNode | null): HTMLElement | undefined =>
  root
    ? (shownRows(root, '[data-agent][aria-current="page"]')[0] ??
      shownRows(root, '[data-epic-link][aria-current="page"]')[0] ??
      shownRows(root)[0])
    : undefined;

/** Gives the list of epics the focus, if the page shows one now. */
export function focusEpics(): boolean {
  const row = currentRow(document.querySelector("[data-epic-nav]"));
  if (row) focusRow(row);
  return row !== undefined;
}
