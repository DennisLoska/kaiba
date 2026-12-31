import ExternalLinkIcon from "lucide-solid/icons/external-link";
import { type ParentProps, Show } from "solid-js";
import { safeHref } from "../lib/links.ts";

/** A link out of Prime. An address that is not safe leaves only the text. */
export function ExternalLink(
  props: ParentProps<{
    href: string | undefined;
    class?: string;
    label?: string;
    /** Shows all of a long address on several lines. Otherwise it ends with an ellipsis. */
    wrap?: boolean;
  }>,
) {
  return (
    <Show when={safeHref(props.href)} fallback={<span class={props.class}>{props.children}</span>}>
      {(href) => (
        <a
          href={href()}
          // A thread opens in its own app, so an empty tab would stay behind.
          target={/^https:/i.test(href()) ? "_blank" : undefined}
          rel="noopener noreferrer"
          aria-label={props.label}
          class={`inline-flex max-w-full min-w-0 items-center gap-1 rounded-sm text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${props.class ?? ""}`}
        >
          <span class={props.wrap ? "min-w-0 [overflow-wrap:anywhere]" : "truncate"}>{props.children}</span>
          <ExternalLinkIcon class="size-3 shrink-0" aria-hidden="true" />
        </a>
      )}
    </Show>
  );
}
