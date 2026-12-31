/** The physics of the canvas, without a DOM: `screen = world * zoom + camera`. */

export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Rect extends Point, Size {}
export interface Camera extends Point {
  zoom: number;
}
/** The space at each side that a panel covers. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export const MIN_ZOOM = 0.2;
export const MAX_ZOOM = 2.5;
const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
/** How much a pull beyond the end gives way. 1 would follow the finger at first. */
const GIVE = 0.55;

export const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/** How far the content follows a pull of `distance` beyond its end. It never reaches `dimension`. */
export function rubberBand(distance: number, dimension: number): number {
  if (dimension <= 0) return 0;
  const pull = Math.abs(distance);
  return Math.sign(distance) * (1 - 1 / ((pull * GIVE) / dimension + 1)) * dimension;
}

/** The pull that `rubberBand` turns into `offset`. */
export function pullFor(offset: number, dimension: number): number {
  if (dimension <= 0) return 0;
  const share = Math.min(Math.abs(offset) / dimension, 0.99);
  return (Math.sign(offset) * (1 / (1 - share) - 1) * dimension) / GIVE;
}

/** `value` within its limits, and a yielding version of it outside. */
export function elastic(value: number, min: number, max: number, dimension: number): number {
  const end = clamp(value, min, max);
  return end + rubberBand(value - end, dimension);
}

export function zoomAt(camera: Camera, zoom: number, anchor: Point): Camera {
  const ratio = zoom / camera.zoom;
  return {
    x: anchor.x - (anchor.x - camera.x) * ratio,
    y: anchor.y - (anchor.y - camera.y) * ratio,
    zoom,
  };
}

export const toWorld = (camera: Camera, point: Point): Point => ({
  x: (point.x - camera.x) / camera.zoom,
  y: (point.y - camera.y) / camera.zoom,
});

/**
 * Where the camera may rest: until an edge of the content reaches the middle of the part that no panel
 * covers. So every card can be brought there, and stays there.
 */
export function restingRange(content: Rect, viewport: Size, zoom: number, insets = NO_INSETS) {
  const x = (insets.left + viewport.width - insets.right) / 2;
  const y = (insets.top + viewport.height - insets.bottom) / 2;
  return {
    minX: x - (content.x + content.width) * zoom,
    maxX: x - content.x * zoom,
    minY: y - (content.y + content.height) * zoom,
    maxY: y - content.y * zoom,
  };
}

export function clampCamera(
  camera: Camera,
  content: Rect,
  viewport: Size,
  insets = NO_INSETS,
): Camera {
  const range = restingRange(content, viewport, camera.zoom, insets);
  return {
    x: clamp(camera.x, range.minX, range.maxX),
    y: clamp(camera.y, range.minY, range.maxY),
    zoom: camera.zoom,
  };
}

/** Centers `rect` in the part of the viewport that no panel covers. */
export function centerOn(rect: Rect, viewport: Size, zoom: number, insets = NO_INSETS): Camera {
  const width = viewport.width - insets.left - insets.right;
  const height = viewport.height - insets.top - insets.bottom;
  return {
    x: insets.left + width / 2 - (rect.x + rect.width / 2) * zoom,
    y: insets.top + height / 2 - (rect.y + rect.height / 2) * zoom,
    zoom,
  };
}

/** Shows all of `rect`, but no closer than `maxZoom`. */
export function fitCamera(rect: Rect, viewport: Size, insets = NO_INSETS, maxZoom = 1): Camera {
  const width = Math.max(viewport.width - insets.left - insets.right, 1);
  const height = Math.max(viewport.height - insets.top - insets.bottom, 1);
  const zoom = Math.min(width / Math.max(rect.width, 1), height / Math.max(rect.height, 1));
  return centerOn(rect, viewport, Math.min(zoom, maxZoom), insets);
}

/** The smallest move that brings `rect` into the free part of the viewport. */
export function revealCamera(camera: Camera, rect: Rect, viewport: Size, insets: Insets): Camera {
  const shift = (start: number, size: number, from: number, to: number) => {
    const end = start + size;
    if (size > to - from) return (from + to) / 2 - (start + end) / 2;
    if (start < from) return from - start;
    return end > to ? to - end : 0;
  };
  const { zoom } = camera;
  const right = viewport.width - insets.right;
  const bottom = viewport.height - insets.bottom;
  return {
    x: camera.x + shift(camera.x + rect.x * zoom, rect.width * zoom, insets.left, right),
    y: camera.y + shift(camera.y + rect.y * zoom, rect.height * zoom, insets.top, bottom),
    zoom,
  };
}

interface Slide {
  speed: number;
  /** The end that pulls this axis back. Set from the moment it went too far until it rests. */
  end: number | undefined;
}
const slideAt = (speed: number): Slide => ({ speed, end: undefined });

type Motion =
  | { kind: "still" }
  | { kind: "held" }
  /** Slides on its own, and swings back from beyond the end. */
  | { kind: "glide"; x: Slide; y: Slide }
  /** Follows a wheel. `pull` is the wanted logarithm of the zoom, also beyond the limits. */
  | { kind: "zoom"; pull: number; anchor: Point; quiet: number }
  | { kind: "fly"; from: Camera; to: Camera; at: number; speed: number };

const FRICTION = 3.4;
const END_STIFFNESS = 190;
const END_DAMPING = 21;
const FLY_STIFFNESS = 150;
const FLY_DAMPING = 20;
const ZOOM_RATE = 18;
/** After this many seconds without a wheel event, the zoom returns into its limits. */
const WHEEL_QUIET = 0.12;
/** How far, as a logarithm, the zoom gives way beyond its limits. */
const ZOOM_GIVE = 0.35;

/** Turns input into the next camera. The owner calls `step` once per frame while it returns true. */
export class CameraEngine {
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  /** With reduced motion every move ends at once, and nothing gives way. */
  reduced = false;
  #viewport: Size = { width: 1, height: 1 };
  #content: Rect = { x: 0, y: 0, width: 1, height: 1 };
  #insets = NO_INSETS;
  #fittingZoom = MIN_ZOOM;
  /** Where the camera was last sent. It may rest there, although a panel made it go far away. */
  #sentZoom = 1;
  #motion: Motion = { kind: "still" };
  #pull: Point = { x: 0, y: 0 };
  #zoomPull = 0;

  get moving(): boolean {
    return this.#motion.kind !== "still" && this.#motion.kind !== "held";
  }

  get minZoom(): number {
    return Math.min(this.#fittingZoom, this.#sentZoom);
  }

  /** Moves nothing by itself. */
  setBounds(viewport: Size, content: Rect, insets = NO_INSETS): void {
    this.#insets = insets;
    this.#viewport = viewport;
    this.#content = content;
    // A large epic must still fit on a small screen.
    this.#fittingZoom = Math.min(MIN_ZOOM, fitCamera(content, viewport).zoom * 0.8);
  }

  jumpTo(camera: Camera): void {
    this.camera = camera;
    this.#sentZoom = camera.zoom;
    this.#motion = { kind: "still" };
  }

  flyTo(to: Camera): void {
    if (this.reduced) return this.jumpTo(to);
    this.#sentZoom = to.zoom;
    this.#motion = { kind: "fly", from: this.camera, to, at: 0, speed: 0 };
  }

  /** Takes hold of the canvas, which stops whatever it was doing without a jump. */
  grab(): void {
    this.#motion = { kind: "held" };
    const { x, y, zoom } = this.camera;
    const range = restingRange(this.#content, this.#viewport, zoom, this.#insets);
    const endX = clamp(x, range.minX, range.maxX);
    const endY = clamp(y, range.minY, range.maxY);
    this.#pull = {
      x: endX + pullFor(x - endX, this.#viewport.width),
      y: endY + pullFor(y - endY, this.#viewport.height),
    };
    const pull = Math.log(zoom);
    const end = clamp(pull, Math.log(this.minZoom), Math.log(MAX_ZOOM));
    this.#zoomPull = end + pullFor(pull - end, ZOOM_GIVE);
  }

  dragBy(dx: number, dy: number): void {
    if (this.#motion.kind !== "held") this.grab();
    this.#pull = { x: this.#pull.x + dx, y: this.#pull.y + dy };
    const { zoom } = this.camera;
    const range = restingRange(this.#content, this.#viewport, zoom, this.#insets);
    const width = this.reduced ? 0 : this.#viewport.width;
    const height = this.reduced ? 0 : this.#viewport.height;
    this.camera = {
      x: elastic(this.#pull.x, range.minX, range.maxX, width),
      y: elastic(this.#pull.y, range.minY, range.maxY, height),
      zoom,
    };
  }

  /** Two fingers that moved from `before` to `after` and spread by `ratio`. */
  pinchBy(ratio: number, before: Point, after: Point): void {
    if (this.#motion.kind !== "held") this.grab();
    this.#zoomPull += Math.log(ratio);
    const camera = zoomAt(this.camera, Math.exp(this.#yieldingZoom(this.#zoomPull)), before);
    this.camera = {
      x: camera.x + after.x - before.x,
      y: camera.y + after.y - before.y,
      zoom: camera.zoom,
    };
  }

  /** Lets go with a velocity in pixels per second. */
  release(vx = 0, vy = 0): void {
    // Something else may have moved it since, and that must not be cut short.
    if (this.#motion.kind !== "held") return;
    const zoom = clamp(this.camera.zoom, this.minZoom, MAX_ZOOM);
    if (this.reduced) return this.#settle();
    if (zoom !== this.camera.zoom) {
      const { width, height } = this.#viewport;
      const center = { x: width / 2, y: height / 2 };
      this.flyTo(
        clampCamera(zoomAt(this.camera, zoom, center), this.#content, this.#viewport, this.#insets),
      );
      return;
    }
    this.#motion = { kind: "glide", x: slideAt(vx), y: slideAt(vy) };
  }

  /** `amount` is a logarithm: positive zooms in, and equal amounts feel equal. */
  zoomBy(amount: number, anchor: Point): void {
    const motion = this.#motion;
    const from = motion.kind === "zoom" ? motion.pull : Math.log(this.camera.zoom);
    // Without a limit, turning back after a long pull would do nothing for a while.
    const [min, max] = [Math.log(this.minZoom) - 1, Math.log(MAX_ZOOM) + 1];
    const pull = clamp(from + amount, min, max);
    if (this.reduced) {
      this.camera = zoomAt(this.camera, this.#limitedZoom(pull), anchor);
      return this.#settle();
    }
    this.#motion = { kind: "zoom", pull, anchor, quiet: 0 };
  }

  /** Advances by `seconds`. Returns whether there is more to come. */
  step(seconds: number): boolean {
    // Springs need short steps to stay stable, also after a dropped frame.
    for (let left = Math.min(seconds, 0.1); left > 1e-6 && this.moving; left -= 1 / 120) {
      this.#advance(Math.min(left, 1 / 120));
    }
    return this.moving;
  }

  #advance(dt: number): void {
    const motion = this.#motion;
    if (motion.kind === "glide") {
      const { x, y, zoom } = this.camera;
      const range = restingRange(this.#content, this.#viewport, zoom, this.#insets);
      this.camera = {
        x: slide(motion.x, x, range.minX, range.maxX, dt),
        y: slide(motion.y, y, range.minY, range.maxY, dt),
        zoom,
      };
      if (motion.x.speed === 0 && motion.y.speed === 0) this.#settle();
    } else if (motion.kind === "zoom") {
      motion.quiet += dt;
      const goal =
        motion.quiet > WHEEL_QUIET
          ? Math.log(this.#limitedZoom(motion.pull))
          : this.#yieldingZoom(motion.pull);
      const now = Math.log(this.camera.zoom);
      const next = goal + (now - goal) * Math.exp(-ZOOM_RATE * dt);
      this.camera = zoomAt(this.camera, Math.exp(next), motion.anchor);
      if (motion.quiet > WHEEL_QUIET && Math.abs(goal - next) < 5e-4) {
        this.camera = zoomAt(this.camera, Math.exp(goal), motion.anchor);
        this.#motion = { kind: "glide", x: slideAt(0), y: slideAt(0) };
      }
    } else if (motion.kind === "fly") {
      motion.speed += (FLY_STIFFNESS * (1 - motion.at) - FLY_DAMPING * motion.speed) * dt;
      motion.at += motion.speed * dt;
      this.camera = between(motion.from, motion.to, motion.at, this.#viewport);
      if (Math.abs(1 - motion.at) < 5e-4 && Math.abs(motion.speed) < 0.01) this.jumpTo(motion.to);
    }
  }

  #settle(): void {
    const zoom = clamp(this.camera.zoom, this.minZoom, MAX_ZOOM);
    this.jumpTo(clampCamera({ ...this.camera, zoom }, this.#content, this.#viewport, this.#insets));
  }

  #limitedZoom(pull: number): number {
    return clamp(Math.exp(pull), this.minZoom, MAX_ZOOM);
  }

  #yieldingZoom(pull: number): number {
    const give = this.reduced ? 0 : ZOOM_GIVE;
    return elastic(pull, Math.log(this.minZoom), Math.log(MAX_ZOOM), give);
  }
}

/** Moves one axis: friction inside the limits, and a spring that pulls back to the end it passed. */
function slide(axis: Slide, at: number, min: number, max: number, dt: number): number {
  const limit = clamp(at, min, max);
  if (limit !== at) axis.end ??= limit;
  if (axis.end === undefined) axis.speed *= Math.exp(-FRICTION * dt);
  else axis.speed -= (END_STIFFNESS * (at - axis.end) + END_DAMPING * axis.speed) * dt;
  if (Math.abs(axis.speed) < 5 && Math.abs(at - (axis.end ?? at)) < 0.4) {
    axis.speed = 0;
    return axis.end ?? at;
  }
  return at + axis.speed * dt;
}

/** `share` may exceed 1, which is what makes a spring swing over. */
function between(from: Camera, to: Camera, share: number, viewport: Size): Camera {
  const mix = (a: number, b: number) => a + (b - a) * share;
  const middle = { x: viewport.width / 2, y: viewport.height / 2 };
  const [start, end] = [toWorld(from, middle), toWorld(to, middle)];
  const zoom = Math.exp(mix(Math.log(from.zoom), Math.log(to.zoom)));
  return {
    x: middle.x - mix(start.x, end.x) * zoom,
    y: middle.y - mix(start.y, end.y) * zoom,
    zoom,
  };
}

/** Whether a wheel event comes from two fingers on a trackpad, which pan, and not from a wheel. */
export function isTrackpadPan(event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">): boolean {
  return event.deltaMode === 0 && (event.deltaX !== 0 || Math.abs(event.deltaY) < 40);
}

/** The speed of a pointer in pixels per second, from its last moves. */
export class VelocityTracker {
  #samples: { x: number; y: number; time: number }[] = [];

  add(x: number, y: number, time: number): void {
    this.#samples.push({ x, y, time });
    this.#samples = this.#samples.filter((sample) => time - sample.time <= 90);
  }

  /** Zero when the pointer rested before `time`, because then nothing was thrown. */
  velocity(time: number): Point {
    const first = this.#samples[0];
    const last = this.#samples.at(-1);
    if (!first || !last || last.time - first.time < 8 || time - last.time > 60)
      return { x: 0, y: 0 };
    const seconds = (last.time - first.time) / 1000;
    const limit = (speed: number) => clamp(speed, -5000, 5000);
    return { x: limit((last.x - first.x) / seconds), y: limit((last.y - first.y) / seconds) };
  }
}
