import ExternalLinkIcon from "lucide-solid/icons/external-link";
import { type ParentProps, Show } from "solid-js";
import { safeHref } from "../lib/links.ts";

/** A link out of Prime. An address that is not safe leaves only the text. */
export function ExternalLink(
  props: ParentProps<{ href: string | undefined; class?: string; label?: string }>,
) {
  return (
    <Show when={safeHref(props.href)} fallback={<span class={props.class}>{props.children}</span>}>
      {(href) => (
        <a
          href={href()}
          // A thread opens in its own app, so an empty tab would stay behind.
          target={href().startsWith("https:") ? "_blank" : undefined}
          rel="noopener noreferrer"
          aria-label={props.label}
          class={`inline-flex min-w-0 items-center gap-1 rounded-sm text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none ${props.class ?? ""}`}
        >
          <span class="truncate">{props.children}</span>
          <ExternalLinkIcon class="size-3 shrink-0" aria-hidden="true" />
        </a>
      )}
    </Show>
  );
}
