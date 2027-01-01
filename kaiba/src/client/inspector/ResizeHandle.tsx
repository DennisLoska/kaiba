import { NARROWEST } from "./width.ts";

/** In pixels, for one press of an arrow key. */
const STEP = 24;

/** The left edge of a panel at the right. It is dragged, or moved with the arrow keys, and a double click resets it. */
export function ResizeHandle(props: {
  label: string;
  width: number;
  widest: number;
  /** `undefined` for the usual width. */
  onResize: (width: number | undefined) => void;
  /** The user is done, so this width is worth keeping. */
  onDone: () => void;
}) {
  let drag: { id: number; from: number; width: number } | undefined;
  const end = (event: PointerEvent) => {
    if (event.pointerId !== drag?.id) return;
    drag = undefined;
    props.onDone();
  };
  const set = (width: number | undefined) => {
    props.onResize(width);
    props.onDone();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuemin={NARROWEST}
      aria-valuemax={props.widest}
      aria-valuenow={props.width}
      tabindex="0"
      title="Drag to resize, double click to reset"
      class="resize-handle"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return;
        drag = { id: event.pointerId, from: event.clientX, width: props.width };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.pointerId === drag?.id) props.onResize(drag.width + drag.from - event.clientX);
      }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDblClick={() => set(undefined)}
      onKeyDown={(event) => {
        const width = {
          ArrowLeft: props.width + STEP,
          ArrowRight: props.width - STEP,
          Home: NARROWEST,
          End: props.widest,
        }[event.key];
        if (width === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        set(width);
      }}
    />
  );
}
