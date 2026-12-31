import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import type { EpicEvent, EpicState } from "../../shared/contracts.ts";
import type { Timeline } from "./timeline.ts";

export const SPEEDS = [0.5, 1, 2, 4] as const;
export type Speed = (typeof SPEEDS)[number];

export interface Replay {
  /** The event that the page shows. It follows the last one while live. */
  seq: Accessor<number>;
  maxSeq: Accessor<number>;
  live: Accessor<boolean>;
  playing: Accessor<boolean>;
  speed: Accessor<Speed>;
  /** The state after `seq`, `undefined` before the first event. */
  state: Accessor<EpicState | undefined>;
  event: Accessor<EpicEvent | undefined>;
  setSpeed: (speed: Speed) => void;
  /** The last event is the present, so going there is going live. */
  seek: (seq: number) => void;
  step: (by: number) => void;
  toggle: () => void;
  goLive: () => void;
}

/**
 * Milliseconds per event at normal speed. A short epic can be read along, and a long one still ends
 * within a few minutes.
 */
export function stepDelay(events: number, speed: Speed): number {
  const normal = Math.min(700, Math.max(90, 90_000 / Math.max(events, 1)));
  return normal / speed;
}

export function createReplay(timeline: Accessor<Timeline>): Replay {
  // Undefined is live, so new events show up without any bookkeeping.
  const [cursor, setCursor] = createSignal<number>();
  const [playing, setPlaying] = createSignal(false);
  const [speed, setSpeedSignal] = createSignal<Speed>(1);
  let timer: ReturnType<typeof setTimeout> | undefined;

  const maxSeq = createMemo(() => timeline().lastSeq);
  // After a re-ingest the history may be shorter than it was.
  const live = createMemo(() => (cursor() ?? maxSeq()) >= maxSeq());
  const seq = createMemo(() => Math.min(cursor() ?? maxSeq(), maxSeq()));

  const pause = () => {
    clearTimeout(timer);
    setPlaying(false);
  };
  // At the end, or beyond it after a re-ingest that shortened the history, only live is left.
  // Otherwise the next events would turn the old position into a replay that nobody asked for.
  createEffect(() => {
    const at = cursor();
    if (at === undefined || at < maxSeq()) return;
    pause();
    setCursor(undefined);
  });
  const move = (to: number) => {
    const target = Math.max(0, Math.round(to));
    setCursor(target >= maxSeq() ? undefined : target);
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        move(seq() + 1);
        if (live()) pause();
        else schedule();
      },
      stepDelay(maxSeq(), speed()),
    );
  };
  onCleanup(() => clearTimeout(timer));

  return {
    seq,
    maxSeq,
    live,
    playing,
    speed,
    state: createMemo(() => timeline().stateAt(seq())),
    event: createMemo(() => timeline().eventAt(seq())),
    setSpeed(next) {
      setSpeedSignal(next);
      if (playing()) schedule();
    },
    seek(to) {
      pause();
      move(to);
    },
    step(by) {
      pause();
      move(seq() + by);
    },
    toggle() {
      if (playing()) return pause();
      if (maxSeq() === 0) return;
      if (live()) setCursor(0);
      setPlaying(true);
      schedule();
    },
    goLive() {
      pause();
      setCursor(undefined);
    },
  };
}
