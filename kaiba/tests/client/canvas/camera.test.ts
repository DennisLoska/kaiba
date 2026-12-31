import { describe, expect, test } from "bun:test";
import {
  type Camera,
  CameraEngine,
  clampCamera,
  elastic,
  fitCamera,
  isTrackpadPan,
  MAX_ZOOM,
  MIN_ZOOM,
  pullFor,
  revealCamera,
  rubberBand,
  toWorld,
  VelocityTracker,
  zoomAt,
} from "../../../src/client/canvas/camera.ts";

const viewport = { width: 1000, height: 600 };
const content = { x: 0, y: 0, width: 2000, height: 800 };

function engine(reduced = false): CameraEngine {
  const result = new CameraEngine();
  result.setBounds(viewport, content);
  result.reduced = reduced;
  return result;
}
function settle(target: CameraEngine): number {
  let frames = 0;
  while (target.step(1 / 60)) {
    frames += 1;
    if (frames > 600) throw new Error("The camera never settles");
  }
  return frames;
}

describe("rubber band", () => {
  test("gives way less and less, and never reaches the dimension", () => {
    expect(rubberBand(0, 1000)).toBe(0);
    expect(rubberBand(100, 1000)).toBeCloseTo(52.1, 1);
    expect(rubberBand(200, 1000) - rubberBand(100, 1000)).toBeLessThan(rubberBand(100, 1000));
    expect(rubberBand(1e9, 1000)).toBeLessThan(1000);
    expect(rubberBand(-100, 1000)).toBe(-rubberBand(100, 1000));
    expect(rubberBand(100, 0)).toBe(0);
  });

  test("pullFor is its inverse", () => {
    for (const pull of [-900, -10, 0, 1, 250, 4000]) {
      expect(pullFor(rubberBand(pull, 700), 700)).toBeCloseTo(pull, 6);
    }
  });

  test("elastic only changes what is beyond a limit", () => {
    expect(elastic(5, 0, 10, 100)).toBe(5);
    expect(elastic(30, 0, 10, 100)).toBeCloseTo(10 + rubberBand(20, 100), 9);
    expect(elastic(-20, 0, 10, 100)).toBeCloseTo(-rubberBand(20, 100), 9);
  });
});

describe("zoom", () => {
  test("keeps the point under the cursor", () => {
    const camera: Camera = { x: 40, y: -30, zoom: 0.7 };
    const cursor = { x: 333, y: 222 };
    const next = zoomAt(camera, 1.9, cursor);
    expect(next.zoom).toBe(1.9);
    expect(toWorld(next, cursor).x).toBeCloseTo(toWorld(camera, cursor).x, 9);
    expect(toWorld(next, cursor).y).toBeCloseTo(toWorld(camera, cursor).y, 9);
  });

  test("a wheel keeps the point under the cursor in every frame", () => {
    const target = engine();
    target.jumpTo({ x: -400, y: -100, zoom: 1 });
    const cursor = { x: 700, y: 200 };
    const before = toWorld(target.camera, cursor);
    target.zoomBy(0.5, cursor);
    for (let frame = 0; frame < 6; frame += 1) {
      target.step(1 / 60);
      expect(toWorld(target.camera, cursor).x).toBeCloseTo(before.x, 6);
    }
    settle(target);
    expect(target.camera.zoom).toBeCloseTo(Math.exp(0.5), 3);
  });

  test("swings back from beyond its limits", () => {
    const target = engine();
    for (let index = 0; index < 10; index += 1) {
      target.zoomBy(0.6, { x: 500, y: 300 });
      target.step(1 / 60);
    }
    for (let frame = 0; frame < 5; frame += 1) {
      target.zoomBy(0.01, { x: 500, y: 300 });
      target.step(1 / 20);
    }
    expect(target.camera.zoom).toBeGreaterThan(MAX_ZOOM);
    settle(target);
    expect(target.camera.zoom).toBeCloseTo(MAX_ZOOM, 3);
  });

  test("a huge epic may be zoomed out until it fits", () => {
    const target = engine();
    expect(target.minZoom).toBe(MIN_ZOOM);
    target.setBounds(viewport, { x: 0, y: 0, width: 40_000, height: 900 });
    expect(target.minZoom).toBeCloseTo(0.02, 6);
  });

  test("two fingers zoom around their middle and move the canvas along", () => {
    const target = engine();
    target.jumpTo({ x: -200, y: -50, zoom: 1 });
    const [before, after] = [
      { x: 400, y: 300 },
      { x: 420, y: 290 },
    ];
    const point = toWorld(target.camera, before);
    target.grab();
    target.pinchBy(1.2, before, after);
    expect(target.camera.zoom).toBeCloseTo(1.2, 9);
    expect(toWorld(target.camera, after).x).toBeCloseTo(point.x, 6);
    expect(toWorld(target.camera, after).y).toBeCloseTo(point.y, 6);
  });
});

describe("pan", () => {
  test("follows the pointer inside the limits and yields outside", () => {
    const target = engine();
    target.jumpTo({ x: 0, y: 0, zoom: 1 });
    target.grab();
    target.dragBy(-100, 20);
    expect(target.camera).toEqual({ x: -100, y: 20, zoom: 1 });
    // The content may rest with its left edge in the middle, at x = 500.
    target.dragBy(900, 0);
    expect(target.camera.x).toBeGreaterThan(500);
    expect(target.camera.x).toBeLessThan(800);
  });

  test("lets go beyond the end, and swings back to it", () => {
    const target = engine();
    target.jumpTo({ x: 0, y: 0, zoom: 1 });
    target.dragBy(1200, 0);
    target.release();
    expect(target.moving).toBe(true);
    expect(settle(target)).toBeGreaterThan(10);
    expect(target.camera.x).toBe(500);
  });

  test("a throw keeps going, slows down and stops", () => {
    const target = engine();
    target.jumpTo({ x: 0, y: 0, zoom: 1 });
    target.grab();
    target.release(-900, 0);
    settle(target);
    expect(target.camera.x).toBeLessThan(-200);
    expect(target.camera.x).toBeGreaterThan(-300);
  });

  test("catching it in the middle of the swing causes no jump", () => {
    const target = engine();
    target.dragBy(1500, 0);
    target.release();
    target.step(1 / 60);
    const { x } = target.camera;
    target.grab();
    target.dragBy(0, 0);
    expect(target.camera.x).toBeCloseTo(x, 6);
  });

  test("reduced motion stops at the end at once", () => {
    const target = engine(true);
    target.jumpTo({ x: 0, y: 0, zoom: 1 });
    target.dragBy(5000, 0);
    expect(target.camera.x).toBe(500);
    target.release(4000, 0);
    expect(target.moving).toBe(false);
    target.flyTo({ x: 1, y: 2, zoom: 1 });
    expect(target.camera).toEqual({ x: 1, y: 2, zoom: 1 });
    target.zoomBy(9, { x: 500, y: 300 });
    expect(target.moving).toBe(false);
    expect(target.camera.zoom).toBeCloseTo(MAX_ZOOM, 9);
  });
});

test("a card revealed next to a panel stays there when it is pressed again", () => {
  // The lower half of a phone below a sheet, and the last card of the content.
  const phone = { width: 390, height: 720 };
  const insets = { top: 68, right: 12, bottom: 470, left: 12 };
  const tall = { x: 0, y: 0, width: 520, height: 2_000 };
  const last = { x: 140, y: 1_860, width: 236, height: 124 };
  const target = new CameraEngine();
  target.setBounds(phone, tall, insets);
  target.jumpTo({ x: 12, y: 0, zoom: 0.7 });
  const goal = revealCamera(target.camera, last, phone, insets);
  target.flyTo(goal);
  settle(target);
  target.grab();
  target.release();
  settle(target);
  expect(target.camera).toEqual(goal);
});

test("a late release does not cut short what came after the drag", () => {
  const target = engine();
  const goal = { x: -300, y: -40, zoom: 0.6 };
  target.dragBy(10, 0);
  target.flyTo(goal);
  target.release();
  settle(target);
  expect(target.camera).toEqual(goal);
});

test("the camera may rest as far away as it was sent, and a click there changes nothing", () => {
  const target = engine();
  target.setBounds(viewport, { x: 0, y: 0, width: 9_000, height: 900 });
  // A panel covers a third of the viewport.
  const goal = { x: 20, y: 200, zoom: 0.07 };
  target.flyTo(goal);
  settle(target);
  target.grab();
  target.release();
  settle(target);
  expect(target.camera.zoom).toBe(0.07);
});

test("taking hold of a pinch beyond the limit again causes no jump", () => {
  const target = engine();
  const middle = { x: 500, y: 300 };
  target.grab();
  target.pinchBy(4, middle, middle);
  const { zoom } = target.camera;
  expect(zoom).toBeGreaterThan(MAX_ZOOM);
  target.grab();
  target.pinchBy(1, middle, middle);
  expect(target.camera.zoom).toBeCloseTo(zoom, 9);
});

test("flying ends exactly at its goal", () => {
  const target = engine();
  const goal = { x: -300, y: -40, zoom: 0.6 };
  target.flyTo(goal);
  settle(target);
  expect(target.camera).toEqual(goal);
});

test("fit shows everything in the part that no panel covers", () => {
  const insets = { top: 60, right: 20, bottom: 80, left: 300 };
  const camera = fitCamera(content, viewport, insets);
  expect(camera.x).toBeGreaterThanOrEqual(300);
  expect(camera.x + content.width * camera.zoom).toBeLessThanOrEqual(980.001);
  expect(camera.y).toBeGreaterThanOrEqual(60);
  expect(camera.y + content.height * camera.zoom).toBeLessThanOrEqual(520.001);
});

test("reveal moves as little as possible", () => {
  const insets = { top: 0, right: 400, bottom: 0, left: 0 };
  const camera = { x: 0, y: 0, zoom: 1 };
  const card = { x: 100, y: 100, width: 200, height: 100 };
  expect(revealCamera(camera, card, viewport, insets)).toEqual(camera);
  const covered = { ...card, x: 700 };
  expect(revealCamera(camera, covered, viewport, insets)).toEqual({ x: -300, y: 0, zoom: 1 });
});

test("the camera cannot rest where nothing is in sight", () => {
  const far = clampCamera({ x: 9e9, y: -9e9, zoom: 1 }, content, viewport);
  expect(far).toEqual({ x: 500, y: -500, zoom: 1 });
});

test("a wheel zooms and two fingers on a trackpad pan", () => {
  expect(isTrackpadPan({ deltaX: 0, deltaY: 120, deltaMode: 0 })).toBe(false);
  expect(isTrackpadPan({ deltaX: 0, deltaY: 3, deltaMode: 1 })).toBe(false);
  expect(isTrackpadPan({ deltaX: 0, deltaY: 4.5, deltaMode: 0 })).toBe(true);
  expect(isTrackpadPan({ deltaX: -80, deltaY: 60, deltaMode: 0 })).toBe(true);
});

test("the velocity counts only the last moves, and none after a rest", () => {
  const tracker = new VelocityTracker();
  tracker.add(-500, 0, 0);
  for (let time = 200; time <= 280; time += 16) tracker.add(time, 0, time);
  expect(tracker.velocity(285).x).toBeCloseTo(1000, 6);
  expect(tracker.velocity(600)).toEqual({ x: 0, y: 0 });
});
