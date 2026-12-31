import { CpuCard, DiskCard, EmptyState, GpuCard, RamCard } from "@pelen/kit/ui";
import Unplug from "lucide-solid/icons/unplug";
import { Show } from "solid-js";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { useHost } from "./host.tsx";

export function HostMonitors() {
  const { telemetry, status, lastReading } = useHost();
  const lost = () => status() === "lost";
  return (
    <section aria-labelledby="host-title">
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
            description="Prime cannot read the hardware of this host. It keeps trying."
          />
        }
      >
        <div
          class="grid grid-cols-1 items-start gap-3 transition-opacity md:grid-cols-2"
          classList={{ "opacity-60": lost() }}
        >
          <div class="grid grid-cols-1 gap-3">
            <CpuCard telemetry={telemetry} />
            <RamCard telemetry={telemetry} />
          </div>
          <div class="grid grid-cols-1 gap-3">
            <GpuCard telemetry={telemetry} />
            <DiskCard telemetry={telemetry} />
          </div>
        </div>
      </Show>
    </section>
  );
}
