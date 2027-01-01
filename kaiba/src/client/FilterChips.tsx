import { cn } from "@pelen/kit/ui";
import { Index, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Icon } from "./inspector/looks.tsx";

export interface FilterChip<T extends string> {
  value: T;
  label: string;
  icon?: Icon;
  /** Null until it is known. It has its room from the start. */
  count?: number | null;
}

/** One of several filters, always exactly one. The chips keep their place, so only text changes. */
export function FilterChips<T extends string>(props: {
  label: string;
  chips: readonly FilterChip<T>[];
  value: T;
  onChange: (value: T) => void;
  class?: string;
}) {
  return (
    <div role="group" aria-label={props.label} class={cn("flex flex-wrap gap-1.5", props.class)}>
      <Index each={props.chips}>
        {(chip) => (
          <button
            type="button"
            aria-pressed={props.value === chip().value}
            onClick={() => props.onChange(chip().value)}
            class="press inline-flex h-8 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:border-primary/50 aria-pressed:bg-primary/10 aria-pressed:text-foreground max-md:h-11 max-md:px-3.5"
          >
            <Show when={chip().icon}>
              {(icon) => <Dynamic component={icon()} class="size-3.5" aria-hidden="true" />}
            </Show>
            {chip().label}
            <Show when={chip().count !== undefined}>
              <span class="text-muted-foreground tabular-nums">{chip().count ?? "\u2007"}</span>
            </Show>
          </button>
        )}
      </Index>
    </div>
  );
}
