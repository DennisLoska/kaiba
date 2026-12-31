import { type Accessor, batch, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js";

/** The time that the edges take to fade out. The same time is in canvas.css. */
const FADE_MS = 120;
/** The time that the cards take. The same time is in canvas.css. */
const MOVE_MS = 460;
/** Taking the transition away too early would cut off its end. */
const SPARE_MS = 40;

/**
 * The way from one layout to another. The cards move by a CSS transition, and the edges, which cannot
 * follow it, fade out and come back when the cards have arrived.
 */
export function createMorph(
  layoutKey: Accessor<string>,
  target: Accessor<unknown>,
  calm: Accessor<boolean>,
) {
  // A counter and not the key, so there and back again quickly is a change too.
  const epoch = createMemo<number>((before) => {
    layoutKey();
    return before + 1;
  }, -1);
  // The last change that got this far. Both states below follow from it, so they are already true
  // when the change of the layout itself arrives anywhere.
  const [faded, setFaded] = createSignal(untrack(epoch));
  const [arrived, setArrived] = createSignal(untrack(epoch));
  let frame = 0;
  let fadeEnd: ReturnType<typeof setTimeout> | undefined;
  let moveEnd: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    cancelAnimationFrame(frame);
    clearTimeout(fadeEnd);
    clearTimeout(moveEnd);
  };
  onCleanup(stop);

  createEffect(
    on([epoch, calm, target], ([now, isCalm]) => {
      stop();
      const fade = () => setFaded(now);
      const arrive = () =>
        batch(() => {
          fade();
          setArrived(now);
        });
      if (isCalm) return arrive();
      if (now === untrack(arrived)) return;
      // The transition starts with the next frame, however late that is.
      frame = requestAnimationFrame(() => {
        fadeEnd = setTimeout(fade, FADE_MS + SPARE_MS);
        moveEnd = setTimeout(arrive, MOVE_MS + SPARE_MS);
      });
    }),
  );

  return {
    /** The edges still show the old layout. */
    frozen: () => !calm() && epoch() !== faded(),
    /** The cards are on their way, by CSS. */
    morphing: () => !calm() && epoch() !== arrived(),
  };
}
