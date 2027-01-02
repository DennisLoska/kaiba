import { cn } from "@pelen/kit/ui";
import Crown from "lucide-solid/icons/crown";
import { Show } from "solid-js";
import { ORCHESTRATOR } from "../lib/route.ts";

/** What an agent is for. The one that runs the epic stands out. */
export function RoleBadge(props: { role: string; class?: string }) {
  const isBoss = () => props.role === ORCHESTRATOR;
  return (
    <span
      data-agent-role={props.role}
      title={props.role}
      class={cn(
        "inline-flex min-w-0 items-center gap-1 rounded px-1.5 text-[0.6875rem] leading-4 font-medium whitespace-nowrap ring-1 ring-inset",
        isBoss() ? "bg-primary/15 text-foreground ring-primary/25" : "bg-muted text-muted-foreground ring-border",
        props.class,
      )}
    >
      <Show when={isBoss()}>
        <Crown class="size-3 shrink-0 text-primary" aria-hidden="true" />
      </Show>
      <span class="truncate">{props.role}</span>
    </span>
  );
}
