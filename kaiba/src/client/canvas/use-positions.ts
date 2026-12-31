import { type Accessor, createEffect, on, onCleanup, untrack } from "solid-js";
import { createStore, produce } from "solid-js/store";
import type { Point } from "./camera.ts";

type Positions = Record<string, Point>;

const STIFFNESS = 170;
const DAMPING = 20;

/**
 * The positions on the screen. They swing to `target` whenever it changes, so cards and edges move
 * together, or take it at once while `jumps` is true. The card in the hand of the user is left alone.
 */
export function createPositions(
  target: Accessor<Positions>,
  jumps: Accessor<boolean>,
  held: Accessor<string | undefined>,
) {
  const [shown, setShown] = createStore<Positions>({});
  let frame = 0;

  const place = (moves: [string, Point][]) =>
    setShown(
      produce((store) => {
        for (const [id, point] of moves) store[id] = point;
      }),
    );

  createEffect(
    on([target, held], ([goal, inHand]) => {
      cancelAnimationFrame(frame);
      const arrived: [string, Point][] = [];
      const isJump = untrack(jumps);
      const moves: { id: string; from: Point; to: Point }[] = [];
      for (const [id, to] of Object.entries(goal)) {
        if (id === inHand) continue;
        const from = untrack(() => shown[id]);
        if (from && from.x === to.x && from.y === to.y) continue;
        if (from && !isJump) moves.push({ id, from, to });
        else arrived.push([id, to]);
      }
      place(arrived);
      if (moves.length === 0) return;

      let at = 0;
      let speed = 0;
      let last = performance.now();
      const tick = (now: number) => {
        for (let left = Math.min((now - last) / 1000, 0.1); left > 1e-6; left -= 1 / 120) {
          const dt = Math.min(left, 1 / 120);
          speed += (STIFFNESS * (1 - at) - DAMPING * speed) * dt;
          at += speed * dt;
        }
        last = now;
        const done = Math.abs(1 - at) < 1e-3 && Math.abs(speed) < 0.02;
        place(
          moves.map(({ id, from, to }) => [
            id,
            done ? to : { x: from.x + (to.x - from.x) * at, y: from.y + (to.y - from.y) * at },
          ]),
        );
        if (!done) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    }),
  );
  onCleanup(() => cancelAnimationFrame(frame));

  return { shown, hold: (id: string, point: Point) => place([[id, point]]) };
}
