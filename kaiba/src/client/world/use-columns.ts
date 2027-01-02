import { createSignal, onCleanup } from "solid-js";

/** From this width of the page on, it has three columns, as world.css says. */
const THREE_COLUMNS_REM = 76;

/**
 * Whether the page that `measure` gets has three columns. A card can then move to the one that has the most
 * room for it, which CSS alone cannot do. The width is that of the page: an open chat takes some of the window.
 */
export function createThreeColumns() {
  const [isThree, setThree] = createSignal(false);
  let observer: ResizeObserver | undefined;
  onCleanup(() => observer?.disconnect());
  const measure = (page: HTMLElement) => {
    const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
    observer = new ResizeObserver(() => setThree(page.clientWidth >= THREE_COLUMNS_REM * rem));
    observer.observe(page);
  };
  return { isThree, measure };
}
