import { type Accessor, createSignal, onCleanup } from "solid-js";
import { type Camera, CameraEngine } from "./camera.ts";

export interface LiveCamera {
  camera: Accessor<Camera>;
  /** Whether it moves on its own. */
  moving: Accessor<boolean>;
  /** Runs `change` on the engine and shows the result, for as many frames as the motion takes. */
  apply: (change: (engine: CameraEngine) => void) => void;
}

export function createCamera(): LiveCamera {
  const engine = new CameraEngine();
  const [camera, setCamera] = createSignal(engine.camera);
  const [moving, setMoving] = createSignal(false);
  let frame = 0;
  let last = 0;

  const tick = (now: number) => {
    const more = engine.step(Math.max(0, now - last) / 1000);
    last = now;
    setCamera(engine.camera);
    setMoving(more);
    frame = more ? requestAnimationFrame(tick) : 0;
  };
  onCleanup(() => cancelAnimationFrame(frame));

  return {
    camera,
    moving,
    apply(change) {
      change(engine);
      setCamera(engine.camera);
      if (!engine.moving) {
        cancelAnimationFrame(frame);
        frame = 0;
        setMoving(false);
        return;
      }
      if (frame !== 0) return;
      last = performance.now();
      setMoving(true);
      frame = requestAnimationFrame(tick);
    },
  };
}
