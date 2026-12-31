import { type Accessor, createSignal, onCleanup } from "solid-js";
import { clamp, isTrackpadPan, type Point, VelocityTracker } from "./camera.ts";
import type { LiveCamera } from "./use-camera.ts";

/** A pointer that moves less than this was a click. */
const MOUSE_SLOP = 4;
const TOUCH_SLOP = 9;
/** On a touch screen a finger on a card pans too, so picking one up takes a moment. */
const LONG_PRESS_MS = 320;

/** A position that is saved needs no more digits than this. */
const tenth = (value: number) => Math.round(value * 10) / 10;

export interface GestureTarget {
  live: LiveCamera;
  positionOf: (nodeId: string) => Point | undefined;
  /** The card follows the pointer. Called again and again. */
  onHold: (nodeId: string, at: Point) => void;
  onDrop: (nodeId: string, at: Point) => void;
  /** The user moved the canvas, so nothing else should. */
  onTakeOver: () => void;
}

type Grip =
  | {
      kind: "pan";
      pointer: number;
      last: Point;
      start: Point;
      tracker: VelocityTracker;
      moved: boolean;
    }
  | {
      kind: "node";
      pointer: number;
      id: string;
      start: Point;
      origin: Point;
      at: Point;
      moved: boolean;
    }
  | { kind: "pinch" };

/** Pointer, touch and wheel for the stage. */
export function createGestures(target: GestureTarget): {
  attach: (stage: HTMLElement) => void;
  grip: Accessor<"pan" | "node" | "pinch" | undefined>;
  held: Accessor<string | undefined>;
} {
  const { live } = target;
  const [gripKind, setGripKind] = createSignal<Grip["kind"]>();
  const [held, setHeld] = createSignal<string>();
  const pointers = new Map<number, Point>();
  let stage: HTMLElement | undefined;
  let grip: Grip | undefined;
  let longPress: ReturnType<typeof setTimeout> | undefined;
  let wheelEnd: ReturnType<typeof setTimeout> | undefined;
  let wheel: { pans: boolean; time: number } = { pans: false, time: 0 };
  let ignoreClick = false;

  const local = (event: MouseEvent): Point => {
    const box = stage?.getBoundingClientRect();
    return { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
  };

  const startPan = (pointer: number, at: Point, moved = false) => {
    grip = { kind: "pan", pointer, last: at, start: at, tracker: new VelocityTracker(), moved };
    live.apply((engine) => engine.grab());
  };

  const letGo = (velocity?: Point) => {
    clearTimeout(longPress);
    const before = grip;
    grip = undefined;
    setGripKind(undefined);
    setHeld(undefined);
    if (before?.kind === "node") {
      if (before.moved) target.onDrop(before.id, before.at);
    } else if (before) {
      live.apply((engine) => engine.release(velocity?.x, velocity?.y));
    }
  };

  const onPointerDown = (event: PointerEvent) => {
    if (event.button > 1) return;
    ignoreClick = false;
    clearTimeout(wheelEnd);
    const at = local(event);
    pointers.set(event.pointerId, at);
    if (pointers.size === 2) {
      letGo();
      grip = { kind: "pinch" };
      setGripKind("pinch");
      target.onTakeOver();
      live.apply((engine) => engine.grab());
      return;
    }
    if (pointers.size > 2) return;

    const id = (event.target as Element).closest<HTMLElement>("[data-node]")?.dataset.node;
    const origin = id === undefined ? undefined : target.positionOf(id);
    const isTouch = event.pointerType === "touch";
    // The middle button always pans, and it must not start the scrolling of the browser.
    if (event.button === 1) event.preventDefault();
    if (id === undefined || !origin || event.button === 1) return startPan(event.pointerId, at);
    const node: Grip = {
      kind: "node",
      pointer: event.pointerId,
      id,
      start: at,
      origin,
      at: origin,
      moved: false,
    };
    if (!isTouch) {
      grip = node;
      return;
    }
    startPan(event.pointerId, at);
    longPress = setTimeout(() => {
      letGo();
      grip = { ...node, moved: true };
      ignoreClick = true;
      setHeld(id);
      setGripKind("node");
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (event: PointerEvent) => {
    const before = pointers.get(event.pointerId);
    if (!before || !grip) return;
    const at = local(event);
    if (grip.kind === "pinch") {
      const other = [...pointers].find(([id]) => id !== event.pointerId)?.[1];
      pointers.set(event.pointerId, at);
      if (!other) return;
      const spread = (point: Point) =>
        Math.max(Math.hypot(point.x - other.x, point.y - other.y), 1);
      const middle = (point: Point) => ({ x: (point.x + other.x) / 2, y: (point.y + other.y) / 2 });
      live.apply((engine) =>
        engine.pinchBy(spread(at) / spread(before), middle(before), middle(at)),
      );
      return;
    }
    pointers.set(event.pointerId, at);
    if (grip.pointer !== event.pointerId) return;
    const slop = event.pointerType === "touch" ? TOUCH_SLOP : MOUSE_SLOP;
    if (!grip.moved) {
      if (Math.hypot(at.x - grip.start.x, at.y - grip.start.y) < slop) return;
      clearTimeout(longPress);
      grip.moved = true;
      ignoreClick = true;
      setGripKind(grip.kind);
      if (grip.kind === "node") setHeld(grip.id);
      else target.onTakeOver();
    }
    if (grip.kind === "node") {
      const { zoom } = live.camera();
      grip.at = {
        x: tenth(grip.origin.x + (at.x - grip.start.x) / zoom),
        y: tenth(grip.origin.y + (at.y - grip.start.y) / zoom),
      };
      target.onHold(grip.id, grip.at);
      return;
    }
    const { last } = grip;
    grip.last = at;
    grip.tracker.add(at.x, at.y, event.timeStamp);
    live.apply((engine) => engine.dragBy(at.x - last.x, at.y - last.y));
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!pointers.delete(event.pointerId)) return;
    if (grip?.kind === "pinch") {
      letGo();
      const [rest] = pointers;
      // The finger that stays goes on panning.
      if (rest) {
        startPan(...rest, true);
        setGripKind("pan");
      }
      ignoreClick = true;
      return;
    }
    if (!grip || grip.pointer !== event.pointerId) return;
    const thrown = grip.kind === "pan" && grip.moved && event.type === "pointerup";
    letGo(thrown && grip.kind === "pan" ? grip.tracker.velocity(event.timeStamp) : undefined);
  };

  const onClick = (event: MouseEvent) => {
    // The end of a drag is a click for the browser, but not for the user.
    if (!ignoreClick || event.detail === 0) return;
    ignoreClick = false;
    event.stopPropagation();
    event.preventDefault();
  };

  const onWheel = (event: WheelEvent) => {
    event.preventDefault();
    if (grip) return;
    target.onTakeOver();
    const unit = event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? 400 : 1;
    // One gesture does one thing, although its last events are small like those of a trackpad.
    if (event.timeStamp - wheel.time > 180) wheel.pans = event.shiftKey || isTrackpadPan(event);
    wheel.time = event.timeStamp;
    const isPinch = event.ctrlKey || event.metaKey;
    if (isPinch || !wheel.pans) {
      const amount = -event.deltaY * unit * (isPinch ? 0.01 : 0.0022);
      live.apply((engine) => engine.zoomBy(clamp(amount, -0.45, 0.45), local(event)));
      return;
    }
    // Chromium already turns Shift into deltaX, and other browsers do not.
    const turned = event.shiftKey && event.deltaX === 0;
    const dx = (turned ? event.deltaY : event.deltaX) * unit;
    const dy = turned ? 0 : event.deltaY * unit;
    live.apply((engine) => engine.dragBy(-dx, -dy));
    clearTimeout(wheelEnd);
    wheelEnd = setTimeout(() => live.apply((engine) => engine.release()), 90);
  };

  // On the window, so a drag goes on over a panel and ends wherever the pointer is let go.
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerUp);
  onCleanup(() => {
    clearTimeout(longPress);
    clearTimeout(wheelEnd);
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
  });

  return {
    grip: gripKind,
    held,
    attach(element) {
      stage = element;
      element.addEventListener("pointerdown", onPointerDown);
      element.addEventListener("click", onClick, { capture: true });
      element.addEventListener("wheel", onWheel, { passive: false });
      element.addEventListener("contextmenu", (event) => {
        // A long press opens it on some phones, in the middle of picking up a card.
        if (pointers.size > 0) event.preventDefault();
      });
    },
  };
}
