import { type JSX, type ParentProps, Show } from "solid-js";

/** A part of the summary. An epic from GitHub has gaps, and this says so instead of hiding them. */
export function Section(
  props: ParentProps<{ title: string; aside?: JSX.Element; empty?: boolean; class?: string }>,
) {
  return (
    <section aria-label={props.title} class={`min-w-0 ${props.class ?? ""}`}>
      <div class="mb-3 flex min-h-8 flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 class="text-base font-semibold tracking-tight">{props.title}</h2>
        {props.aside}
      </div>
      <Show
        when={!props.empty}
        fallback={
          <p class="rounded-xl border border-dashed border-border px-4 py-6 text-sm text-muted-foreground">
            Not recorded
          </p>
        }
      >
        {props.children}
      </Show>
    </section>
  );
}
