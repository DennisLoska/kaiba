import { SystemStatusStrip } from "@pelen/kit/ui";
import Unplug from "lucide-solid/icons/unplug";
import { Show } from "solid-js";
import { AppLink } from "../lib/navigation.ts";
import { RESOURCES_PATH } from "../lib/route.ts";
import { useHost } from "./host.tsx";

/** CPU, RAM and GPU in the header, as wide as its content. A click leads to the details. */
export function HostStrip(props: { class?: string }) {
  const { telemetry, status, lastReading } = useHost();
  // The placeholder is as large as the readings of a host with a GPU, so the strip does not grow.
  const look = () => {
    if (!telemetry.snapshot()) return "min-w-[25.45rem]";
    return lastReading() ? "opacity-60" : "";
  };
  return (
    <Show when={telemetry.snapshot() || status() !== "lost"}>
      <AppLink
        href={RESOURCES_PATH}
        class={`press group relative inline-flex w-fit rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${props.class ?? ""}`}
      >
        <span class="sr-only">Resources of the host</span>
        {/* The storage is on the page behind the link. */}
        <SystemStatusStrip
          telemetry={telemetry}
          variant="compact"
          class={`min-h-6.5 flex-nowrap transition-colors group-hover:bg-muted/40 [&_[data-metric=disk]]:hidden ${look()}`}
        />
        <Show when={lastReading()}>
          {(text) => (
            // On the corner, so the header does not move when a reading gets old.
            <span
              title={text()}
              class="absolute -top-1.5 -left-1.5 rounded-full border border-warning/50 bg-background p-0.5 text-warning"
            >
              <Unplug class="size-3" aria-hidden="true" />
              <span class="sr-only">{text()}</span>
            </span>
          )}
        </Show>
      </AppLink>
    </Show>
  );
}
