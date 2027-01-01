import { cn, CpuCard, DiskCard, EmptyState, GpuCard, RamCard } from "@pelen/kit/ui";
import Unplug from "lucide-solid/icons/unplug";
import { type ParentProps, Show } from "solid-js";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { PART } from "../world/arrival.ts";
import { HOST_ID, partId, type WorldPart } from "../world/parts.ts";
import { useHost } from "./host.tsx";

/** `class` holds the place of the readings until they are there. */
const Part = (props: ParentProps<{ part: WorldPart; class?: string }>) => (
  <div id={partId(props.part)} class={cn("grid min-w-0 grid-cols-1 rounded-xl", PART, props.class)}>
    {props.children}
  </div>
);

export function HostMonitors() {
  const { telemetry, status, lastReading } = useHost();
  const lost = () => status() === "lost";
  return (
    <section id={HOST_ID} aria-labelledby="host-title" class={cn("rounded-xl", PART)}>
      <div class="mb-3 flex min-h-6 flex-wrap items-center gap-2">
        <h2 id="host-title" class="text-base font-semibold tracking-tight">
          Host
        </h2>
        <Show when={lastReading()}>
          {(text) => <Pill look={{ icon: Unplug, tint: TINTS.warn, label: text() }} />}
        </Show>
      </div>
      <Show
        when={telemetry.snapshot() || !lost()}
        fallback={
          <EmptyState
            icon={<Unplug class="size-6" />}
            title="Host readings are unavailable"
            description="Kaiba cannot read the hardware of this host. It keeps trying."
          />
        }
      >
        <div
          class="grid grid-cols-1 items-start gap-3 transition-opacity md:grid-cols-2"
          classList={{ "opacity-60": lost() }}
        >
          <div class="grid grid-cols-1 gap-3">
            <Part part="cpu" class="min-h-63">
              <CpuCard telemetry={telemetry} />
            </Part>
            <Part part="ram" class="min-h-49.5">
              <RamCard telemetry={telemetry} />
            </Part>
          </div>
          <div class="grid grid-cols-1 gap-3">
            <Part part="gpu" class="min-h-53">
              <GpuCard telemetry={telemetry} />
            </Part>
            <Part part="disk">
              <DiskCard telemetry={telemetry} />
            </Part>
          </div>
        </div>
      </Show>
    </section>
  );
}
