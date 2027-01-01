import { onCleanup } from "solid-js";

/**
 * Calls `onRemoved` when the element with the focus is taken out of `root`, by a click on it or by the
 * server. The browser then gives the focus to the body, where the next letters move the canvas.
 */
export function onFocusRemoved(root: HTMLElement, onRemoved: () => void): void {
  let focused: Element | undefined;
  root.addEventListener("focusin", ({ target }) => (focused = target as Element));
  root.addEventListener("focusout", ({ target }) => {
    // A removal can send this event too, so only the time after it tells whether the user has left.
    queueMicrotask(() => {
      if (root.contains(target as Element) && document.activeElement !== target && focused === target) {
        focused = undefined;
      }
    });
  });
  const observer = new MutationObserver(() => {
    if (!focused || root.contains(focused)) return;
    focused = undefined;
    if (document.activeElement === document.body) onRemoved();
  });
  observer.observe(root, { childList: true, subtree: true });
  onCleanup(() => observer.disconnect());
}
