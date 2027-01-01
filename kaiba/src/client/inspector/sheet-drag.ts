/** From this speed on, in pixels per millisecond, a short way is enough. */
const FLICK = 0.5;
/** A shorter way is a tap, or a hand that is not quite still. */
const SLACK = 24;

export type SheetMove = "close" | "taller" | "lower" | "stay";

/** What letting go of a sheet means. `by` is how far down it is from where it was, and `speed` how fast. */
export function sheetMove(by: number, speed: number, height: number, isTall: boolean): SheetMove {
  if (Math.abs(by) < SLACK) return "stay";
  if (by < 0) return isTall ? "stay" : "taller";
  const isFar = by > height * 0.35;
  if (isTall && !(isFar && speed > FLICK) && by < height * 0.6) return "lower";
  return isFar || speed > FLICK ? "close" : "stay";
}

/**
 * Lets a finger move the sheet of a phone: down to close it, and up for a taller one. The sheet is always right
 * below the finger, so it has no transition meanwhile.
 */
export function attachSheetDrag(
  sheet: HTMLElement,
  options: { isSheet: () => boolean; isTall: () => boolean; onMove: (move: SheetMove) => void },
): () => void {
  let drag: { id: number; from: number; height: number; by: number; speed: number; at: number } | undefined;
  const down = (event: PointerEvent) => {
    const target = event.target as Element;
    const isHandle = target.closest("[data-sheet-handle], .chat-header") !== null;
    if (!options.isSheet() || !isHandle || !event.isPrimary || event.button !== 0 || target.closest("button, a")) return;
    drag = { id: event.pointerId, from: event.clientY, height: sheet.offsetHeight, by: 0, speed: 0, at: event.timeStamp };
    sheet.setPointerCapture(event.pointerId);
  };
  const move = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const by = event.clientY - drag.from;
    const time = event.timeStamp - drag.at;
    if (time > 0) drag.speed = (by - drag.by) / time;
    drag.by = by;
    drag.at = event.timeStamp;
    sheet.dataset.dragging = "";
    // Upwards it gives way less and less, and becomes taller when the finger lets go.
    sheet.style.translate = `0 ${by > 0 ? by : -12 * Math.log1p(-by / 24)}px`;
  };
  const up = (event: PointerEvent) => {
    if (!drag || event.pointerId !== drag.id) return;
    const { by, height } = drag;
    // A finger that has rested before it let go was not fast.
    const speed = event.timeStamp - drag.at > 80 ? 0 : drag.speed;
    drag = undefined;
    delete sheet.dataset.dragging;
    sheet.style.translate = "";
    if (event.type === "pointerup") options.onMove(sheetMove(by, speed, height, options.isTall()));
  };
  sheet.addEventListener("pointerdown", down);
  sheet.addEventListener("pointermove", move);
  sheet.addEventListener("pointerup", up);
  sheet.addEventListener("pointercancel", up);
  // For example when a menu of the browser takes over.
  sheet.addEventListener("lostpointercapture", up);
  return () => {
    sheet.removeEventListener("pointerdown", down);
    sheet.removeEventListener("pointermove", move);
    sheet.removeEventListener("pointerup", up);
    sheet.removeEventListener("pointercancel", up);
    sheet.removeEventListener("lostpointercapture", up);
  };
}
