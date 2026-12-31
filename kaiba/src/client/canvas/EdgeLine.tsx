import { createMemo, Show } from "solid-js";
import type { EdgeKind, NodeStatus } from "../../shared/contracts.ts";
import type { Point, Size } from "./camera.ts";
import { type EdgeCurve, edgeCurve, type Orientation } from "./layout.ts";

export type EdgeTone = "idle" | "done" | "active" | "stuck";

/** What an edge says follows from the node that waits at its end. */
export function edgeTone(from: NodeStatus, to: NodeStatus): EdgeTone {
  if (to === "running") return "active";
  if (to === "blocked" || to === "failed" || from === "failed") return "stuck";
  return ["passed", "merged", "waiting"].includes(to) ? "done" : "idle";
}

export function EdgeLine(props: {
  id: string;
  kind: EdgeKind;
  tone: EdgeTone;
  from: Point;
  to: Point;
  size: Size;
  orientation: Orientation;
  /** No other card lies on the way down. */
  clear: boolean;
  faded: boolean;
  /** Keeps its path, although its cards are already on their way to another layout. */
  frozen: boolean;
}) {
  const curve = createMemo<EdgeCurve>((before) =>
    props.frozen && before
      ? before
      : edgeCurve(props.from, props.to, props.size, props.orientation, props),
  );
  return (
    <g
      class="edge"
      data-edge={props.id}
      data-tone={props.tone}
      data-kind={props.kind}
      data-faded={props.faded ? "" : undefined}
    >
      <path class="edge-line" d={curve().path} />
      <Show when={props.tone === "active"}>
        <path class="edge-pulse" d={curve().path} pathLength="100" />
      </Show>
      <path
        class="edge-head"
        d="M0 0L-9 -5L-9 5Z"
        transform={`translate(${curve().end.x} ${curve().end.y}) rotate(${curve().heading})`}
      />
      <Show when={props.kind === "gates"}>
        <path
          class="edge-gate"
          d="M0 -6L6 0L0 6L-6 0Z"
          transform={`translate(${curve().middle.x} ${curve().middle.y})`}
        />
      </Show>
    </g>
  );
}
