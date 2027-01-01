import { Skeleton } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import Clock from "lucide-solid/icons/clock";
import Coins from "lucide-solid/icons/coins";
import Gauge from "lucide-solid/icons/gauge";
import Hourglass from "lucide-solid/icons/hourglass";
import KeyRound from "lucide-solid/icons/key-round";
import MemoryStick from "lucide-solid/icons/memory-stick";
import Server from "lucide-solid/icons/server";
import { createMemo, For, Match, Show, Switch } from "solid-js";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { latestWorld, serverTime } from "../dashboard/world.ts";
import { formatClock } from "../inspector/format.ts";
import { type Icon, Pill, TINTS } from "../inspector/looks.tsx";
import { api } from "../lib/api.ts";
import { useEpics } from "../lib/epics.tsx";
import { createLiveQuery, useLive } from "../lib/live.tsx";
import { HostMonitors } from "../resources/HostMonitors.tsx";
import { useHost } from "../resources/host.tsx";
import { LoadAlert } from "../ui.tsx";
import { Agents } from "./Agents.tsx";
import { createArrival } from "./arrival.ts";
import { Capacity } from "./Capacity.tsx";
import { Card } from "./Card.tsx";
import { CpuQueue } from "./CpuQueue.tsx";
import { GpuMemory } from "./GpuMemory.tsx";
import { Leases } from "./Leases.tsx";
import { HOST_PARTS } from "./parts.ts";
import { Processes } from "./Processes.tsx";
import { Quota } from "./Quota.tsx";
import { Services } from "./Services.tsx";
import { Waiting } from "./Waiting.tsx";
import "./world.css";

/** What the host has to share right now, who holds it, and how the host itself is doing. */
export default function WorldView() {
  const live = useLive();
  const { epics, now } = useEpics();
  const epicIds = createMemo(() => new Set(epics().map(({ epic_id }) => epic_id)));
  // The stream sends the world, too. REST answers also while the stream is down.
  const loaded = createLiveQuery(
    async () => ({ snapshot: await api.world(), receivedAt: Date.now() }),
    () => false,
  );
  const received = createMemo(() => latestWorld(live.world(), loaded.data()));
  const world = () => received()?.snapshot;
  const serverNow = () => {
    const latest = received();
    return latest ? serverTime(latest, now()) : now();
  };

  const { telemetry, status } = useHost();
  createArrival((part) => {
    const isWorldKnown = world() !== undefined || loaded.error() !== undefined;
    // The host is at the bottom, below what the world needs.
    if (!HOST_PARTS.includes(part)) return isWorldKnown;
    return isWorldKnown && (telemetry.snapshot() !== undefined || status() === "lost");
  });

  return (
    <div class="world">
      <div class="world-page">
        <header class="flex min-h-6 items-center justify-between gap-3">
          <h1 class="text-lg leading-6 font-semibold tracking-tight">World</h1>
          <Show when={live.status() === "reconnecting" && world()}>
            {(last) => (
              <Pill
                look={{ icon: Clock, tint: TINTS.warn, label: `As of ${formatClock(last().ts)}` }}
              />
            )}
          </Show>
        </header>
        <ConnectionBanner />
        <Switch fallback={<Loading />}>
          <Match when={world()}>
            {(snapshot) => {
              const shared = () => ({ now: serverNow(), epicIds: epicIds() });
              return (
                <>
                  <Waiting world={snapshot()} {...shared()} />
                  <div class="world-columns">
                    <div class="world-column">
                      <Agents agents={snapshot().agents} />
                      <Show when={snapshot().cpu}>{(cpu) => <CpuQueue cpu={cpu()} {...shared()} />}</Show>
                      <Show when={snapshot().processes}>
                        {(processes) => <Processes processes={processes()} {...shared()} />}
                      </Show>
                    </div>
                    <div class="world-column">
                      <GpuMemory gpus={snapshot().gpus} waits={snapshot().waits} />
                      <Services tmp={snapshot().tmp} postgres={snapshot().postgres} />
                    </div>
                    <div class="world-column">
                      <Leases leases={snapshot().leases} waits={snapshot().waits} {...shared()} />
                      <Capacity
                        capacity={snapshot().capacity}
                        observed={snapshot().observed}
                        waits={snapshot().waits}
                        now={serverNow()}
                      />
                      <Quota quota={snapshot().quota} now={serverNow()} />
                    </div>
                  </div>
                </>
              );
            }}
          </Match>
          <Match when={loaded.error()}>
            <LoadAlert
              title="The world state could not be loaded"
              error={loaded.error()}
              onRetry={loaded.refetch}
            />
          </Match>
        </Switch>
        <HostMonitors />
      </div>
    </div>
  );
}

/** The cards with their titles, about as large as on a host where some work is going on. */
const Loading = () => (
  <>
    <Card title="Waiting" icon={Hourglass} slim />
    <div class="world-columns" aria-busy="true" aria-label="Loading the world state">
      <div class="world-column">
        <Placeholder title="Running agents" icon={Bot} lines={2} />
      </div>
      <div class="world-column">
        <Placeholder title="GPU memory" icon={MemoryStick} lines={12} />
        <Placeholder title="Shared services" icon={Server} lines={2} />
      </div>
      <div class="world-column">
        <Placeholder title="Leases" icon={KeyRound} lines={4} />
        <Placeholder title="Capacity" icon={Gauge} lines={4} />
        <Placeholder title="Model quota" icon={Coins} lines={5} />
      </div>
    </div>
  </>
);

const Placeholder = (props: { title: string; icon: Icon; lines: number }) => (
  <Card title={props.title} icon={props.icon} scrolls>
    <div class="space-y-2">
      <For each={Array.from({ length: props.lines })}>
        {(_, index) => <Skeleton class={`h-4 ${index() % 2 === 0 ? "w-full" : "w-2/3"}`} />}
      </For>
    </div>
  </Card>
);
