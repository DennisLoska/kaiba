import {
  CpuCard,
  createSystemTelemetry,
  DiskCard,
  EmptyState,
  GpuCard,
  RamCard,
  SystemStatusStrip,
  type SystemTelemetryController,
} from "@pelen/kit/ui";
import Unplug from "lucide-solid/icons/unplug";
import { type Accessor, createSignal, onCleanup, Show } from "solid-js";
import { formatClock } from "../inspector/format.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { type HostStatus, hostClient } from "./host-stream.ts";

export interface HostTelemetry {
  telemetry: SystemTelemetryController;
  status: Accessor<HostStatus>;
}

const HOST_ID = "host";

/**
 * Follows the hardware of the host. A hidden tab lets go of its connection, because a browser opens
 * only six to one host over HTTP/1.1, and every tab already holds one for the epics.
 */
export function createHostTelemetry(): HostTelemetry {
  const [status, setStatus] = createSignal<HostStatus>("connecting");
  const telemetry = createSystemTelemetry({
    client: hostClient({ onStatus: setStatus }),
    paused: document.hidden,
  });
  const follow = () => {
    // Until the next reading arrives, the last one is as old as the pause.
    setStatus("connecting");
    telemetry.setPaused(document.hidden);
  };
  document.addEventListener("visibilitychange", follow);
  onCleanup(() => document.removeEventListener("visibilitychange", follow));
  return { telemetry, status };
}

/** Marks a reading that is not from now. */
function LastReading(props: { host: HostTelemetry }) {
  const old = () => (props.host.status() === "live" ? undefined : props.host.telemetry.snapshot());
  return (
    <Show when={old()}>
      {(last) => (
        <Pill
          look={{
            icon: Unplug,
            tint: TINTS.warn,
            label: `Last reading at ${formatClock(new Date(last().timestamp).toISOString())}`,
          }}
        />
      )}
    </Show>
  );
}

/** The readings in one line. A click leads to the details. */
export function HostStrip(props: { host: HostTelemetry }) {
  const available = () => props.host.telemetry.snapshot() || props.host.status() === "connecting";
  return (
    <Show when={available()}>
      <div class="flex flex-wrap items-center gap-2">
        <SystemStatusStrip
          telemetry={props.host.telemetry}
          class="press w-auto flex-1 max-md:min-h-11 max-md:basis-full"
          onClick={() => {
            const target = document.getElementById(HOST_ID);
            const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
            target?.scrollIntoView({ behavior: calm ? "auto" : "smooth" });
            target?.focus({ preventScroll: true });
          }}
        />
        <LastReading host={props.host} />
      </div>
    </Show>
  );
}

export function HostMonitors(props: { host: HostTelemetry; class?: string }) {
  const reading = () => props.host.telemetry.snapshot();
  const lost = () => props.host.status() === "lost";
  return (
    <section
      id={HOST_ID}
      tabindex="-1"
      aria-labelledby="host-title"
      class={`scroll-mt-20 focus:outline-none ${props.class ?? ""}`}
    >
      <div class="mb-3 flex min-h-6 flex-wrap items-center gap-2">
        <h2 id="host-title" class="text-base font-semibold tracking-tight">
          Host
        </h2>
        <LastReading host={props.host} />
      </div>
      <Show
        when={reading() || !lost()}
        fallback={
          <EmptyState
            icon={<Unplug class="size-6" />}
            title="Host readings are unavailable"
            description="Prime cannot read the hardware of this host. It keeps trying."
          />
        }
      >
        <div
          class="grid items-start gap-3 transition-opacity md:grid-cols-2"
          classList={{ "opacity-60": lost() }}
        >
          <div class="grid gap-3">
            <CpuCard telemetry={props.host.telemetry} />
            <RamCard telemetry={props.host.telemetry} />
          </div>
          <div class="grid gap-3">
            <GpuCard telemetry={props.host.telemetry} />
            <DiskCard telemetry={props.host.telemetry} />
          </div>
        </div>
      </Show>
    </section>
  );
}
