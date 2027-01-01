import { type JSX, Show } from "solid-js";

/**
 * One of the tabs at the right of the canvas. It opens its card below, and a second click closes it. As none of
 * them has to be open, they are buttons for a screen reader.
 */
export function SideTab(props: {
  name: string;
  /** Also says what its badge does. */
  label?: string;
  icon: JSX.Element;
  badge?: JSX.Element;
  /** The id of its card. */
  controls: string;
  open: boolean;
  onToggle: () => void;
  class?: string;
  /** Something new waits behind it. */
  ring?: boolean;
  ref: (element: HTMLButtonElement) => void;
}) {
  return (
    <button
      ref={(element) => props.ref(element)}
      type="button"
      class={`canvas-tab press ${props.class ?? ""}`}
      data-ring={props.ring ? "" : undefined}
      aria-label={props.label ?? props.name}
      title={props.name}
      aria-expanded={props.open}
      aria-controls={props.controls}
      onClick={() => props.onToggle()}
    >
      {props.icon}
      <span class="canvas-tab-name">{props.name}</span>
      {props.badge}
    </button>
  );
}

export const TabCount = (props: { value: number }) => (
  <Show when={props.value > 0}>
    <span class="rounded-full bg-muted px-1.5 text-[11px] leading-4 font-semibold tabular-nums">{props.value}</span>
  </Show>
);
