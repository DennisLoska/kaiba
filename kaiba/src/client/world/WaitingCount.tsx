import Hourglass from "lucide-solid/icons/hourglass";
import { Show } from "solid-js";
import { Pill, TINTS } from "../inspector/looks.tsx";

/** How many agents wait for something. Nothing while nobody does. */
export const WaitingCount = (props: { count: number }) => (
  <Show when={props.count > 0}>
    <span data-waiting={props.count} class="inline-flex">
      <Pill look={{ icon: Hourglass, tint: TINTS.info, label: `${props.count} waiting` }} />
    </span>
  </Show>
);
