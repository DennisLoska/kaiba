import Bot from "lucide-solid/icons/bot";
import { createMemo, Index, Show } from "solid-js";
import type { WorldAgents } from "../../shared/contracts.ts";
import { Card } from "./Card.tsx";
import { agentsTotal, providerName } from "./order.ts";

/** How many agents of each provider run. An unknown count is said, and is in no sum. */
export function Agents(props: { agents: readonly WorldAgents[] }) {
  const total = createMemo(() => agentsTotal(props.agents));
  return (
    <Card
      title="Running agents"
      part="agents"
      icon={Bot}
      aside={
        <Show when={total().running !== null} fallback="Unknown">
          <span class="font-medium text-foreground">{total().running || "None"}</span> running
        </Show>
      }
    >
      <ul class="grid grid-cols-2 gap-x-6 gap-y-1">
        <Index each={props.agents}>
          {(agent) => (
            <li
              data-agent={agent().provider}
              class="flex items-baseline justify-between gap-2 text-sm"
            >
              <span class="min-w-0 [overflow-wrap:anywhere]">{providerName(agent().provider)}</span>
              <span
                class={`tabular-nums ${agent().running ? "font-medium" : "text-xs text-muted-foreground"}`}
              >
                {agent().running === null ? "Unknown" : agent().running || "None"}
              </span>
            </li>
          )}
        </Index>
      </ul>
      <Show when={total().running !== null && total().unknown.length > 0}>
        <p class="mt-1 text-xs text-muted-foreground">
          The total leaves out {total().unknown.join(" and ")}.
        </p>
      </Show>
    </Card>
  );
}
