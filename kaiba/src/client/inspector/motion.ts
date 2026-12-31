import { type Accessor, createSignal, onCleanup } from "solid-js";

/** Whether `query` matches now. Reactive. */
export function createMediaQuery(query: string): Accessor<boolean> {
  const list = window.matchMedia(query);
  const [matches, setMatches] = createSignal(list.matches);
  const update = () => setMatches(list.matches);
  list.addEventListener("change", update);
  onCleanup(() => list.removeEventListener("change", update));
  return matches;
}

export const createReducedMotion = () => createMediaQuery("(prefers-reduced-motion: reduce)");
