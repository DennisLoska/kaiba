import type { JSX } from "solid-js";

/** Its children grow into sight and shrink out of it. Closed, they take no room, no focus and no keys. */
export function Fold(props: { open: boolean; children: JSX.Element }) {
  return (
    <div class="fold" data-open={props.open ? "" : undefined} inert={!props.open}>
      <div class="fold-body">{props.children}</div>
    </div>
  );
}
