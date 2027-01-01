import { Show } from "solid-js";
import type { WorldWait } from "../../shared/contracts.ts";
import { AppLink } from "../lib/navigation.ts";
import { epicPath } from "../lib/route.ts";

/** An epic that Kaiba knows has a page to go to. */
export const EpicName = (props: { id: string; epicIds: ReadonlySet<string> }) => (
  <Show
    when={props.epicIds.has(props.id)}
    fallback={<span class="font-mono break-all">{props.id}</span>}
  >
    <AppLink
      href={epicPath(props.id, "canvas")}
      class="rounded-sm font-mono break-all text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {props.id}
    </AppLink>
  </Show>
);

/** An agent, and below it its epic. */
export const AgentName = (props: {
  agent: Pick<WorldWait, "owner" | "epic_id">;
  epicIds: ReadonlySet<string>;
}) => (
  <span class="block min-w-0 text-xs leading-4 text-muted-foreground">
    <span class="block text-sm leading-5 font-medium break-all text-foreground">
      {props.agent.owner}
    </span>
    <Show when={props.agent.epic_id}>
      {(id) => <EpicName id={id()} epicIds={props.epicIds} />}
    </Show>
  </span>
);
