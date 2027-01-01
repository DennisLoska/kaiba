import { cn } from "@pelen/kit/ui";
import { createUniqueId, type JSX, type ParentProps, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Icon } from "../inspector/looks.tsx";
import { PART } from "./arrival.ts";
import { partId, type WorldPart } from "./parts.ts";

/** A thing in a card. It stands on a ground of its own, so there is no border within a border. */
export const TILE = "rounded-lg border border-transparent bg-foreground/5";

/** One part of the world. All of them have the same header, padding and distances. */
export function Card(
  props: ParentProps<{
    title: string;
    /** Makes it a place that an address can lead to. */
    part?: WorldPart;
    icon: Icon;
    aside?: JSX.Element;
    class?: string;
    /** Only the line of the title, for a part that has nothing to show. */
    slim?: boolean;
  }>,
) {
  const id = createUniqueId();
  return (
    <section
      id={props.part && partId(props.part)}
      aria-labelledby={id}
      class={cn(
        "min-w-0 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-sm",
        props.part && PART,
        props.slim && "py-2.5",
        props.class,
      )}
    >
      <div
        class={cn("flex min-h-6 items-center justify-between gap-3", !props.slim && "mb-3")}
      >
        <h2 id={id} class="flex items-center gap-2 text-base font-semibold tracking-tight">
          <Dynamic component={props.icon} class="size-4 text-muted-foreground" aria-hidden="true" />
          {props.title}
        </h2>
        <Show when={props.aside}>
          <span class="text-right text-xs text-muted-foreground tabular-nums">{props.aside}</span>
        </Show>
      </div>
      {props.children}
    </section>
  );
}
