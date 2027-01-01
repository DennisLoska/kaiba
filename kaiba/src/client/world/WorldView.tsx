import { PageHeader, Skeleton } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import Clock from "lucide-solid/icons/clock";
import Coins from "lucide-solid/icons/coins";
import Gauge from "lucide-solid/icons/gauge";
import Hourglass from "lucide-solid/icons/hourglass";
import KeyRound from "lucide-solid/icons/key-round";
import Server from "lucide-solid/icons/server";
import { createMemo, For, type JSX, Match, Show, Switch } from "solid-js";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { latestWorld, serverTime } from "../dashboard/world.ts";
import { formatClock } from "../inspector/format.ts";
import { type Icon, Pill, TINTS } from "../inspector/looks.tsx";
import { createMediaQuery } from "../inspector/motion.ts";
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
import { Leases } from "./Leases.tsx";
import { HOST_PARTS } from "./parts.ts";
import { Processes } from "./Processes.tsx";
import { Quota } from "./Quota.tsx";
import { Services } from "./Services.tsx";
import { Waiting } from "./Waiting.tsx";

/** Three columns from 2xl on: capacity, leases with the services, and agents with the quota. */
const COLUMNS =
  "grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem] 2xl:grid-cols-[minmax(0,1fr)_25rem_22rem]";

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
    <div class="mx-auto w-full max-w-[96rem] space-y-5 px-4 py-6 md:px-6">
      <PageHeader
        title="World"
        description="What this host shares, who holds it, and how much is left."
        actions={
          <Show when={live.status() === "reconnecting" && world()}>
            {(last) => (
              <Pill
                look={{ icon: Clock, tint: TINTS.warn, label: `As of ${formatClock(last().ts)}` }}
              />
            )}
          </Show>
        }
      />
      <ConnectionBanner />
      <Switch fallback={<Loading />}>
        <Match when={world()}>
          {(snapshot) => (
            <div class="space-y-4">
              <Waiting world={snapshot()} now={serverNow()} epicIds={epicIds()} />
              <Show when={snapshot().cpu}>
                {(cpu) => <CpuQueue cpu={cpu()} now={serverNow()} epicIds={epicIds()} />}
              </Show>
              <Show when={snapshot().processes}>
                {(processes) => <Processes processes={processes()} now={serverNow()} epicIds={epicIds()} />}
              </Show>
              <Columns
                services={() => <Services tmp={snapshot().tmp} postgres={snapshot().postgres} />}
                capacity={
                  <Capacity
                    capacity={snapshot().capacity}
                    observed={snapshot().observed}
                    gpus={snapshot().gpus}
                    waits={snapshot().waits}
                    now={serverNow()}
                  />
                }
                leases={
                  <Leases
                    leases={snapshot().leases}
                    waits={snapshot().waits}
                    now={serverNow()}
                    epicIds={epicIds()}
                  />
                }
                agents={<Agents agents={snapshot().agents} />}
                quota={<Quota quota={snapshot().quota} now={serverNow()} />}
              />
            </div>
          )}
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
  );
}

/** The services are a short card, so they go below the shortest column, which is another one from 2xl on. */
function Columns(props: {
  capacity: JSX.Element;
  leases: JSX.Element;
  agents: JSX.Element;
  quota: JSX.Element;
  /** Made only where it stands. */
  services: () => JSX.Element;
}) {
  const hasThreeColumns = createMediaQuery("(width >= 96rem)");
  return (
    <div class={COLUMNS}>
      <div class="grid min-w-0 gap-4 2xl:contents">
        {props.capacity}
        <div class="grid min-w-0 gap-4">
          {props.leases}
          <Show when={hasThreeColumns()}>{props.services()}</Show>
        </div>
      </div>
      <div class="grid min-w-0 items-start gap-4 md:max-lg:grid-cols-2">
        {props.agents}
        <div class="min-w-0 md:max-lg:row-span-2">{props.quota}</div>
        <Show when={!hasThreeColumns()}>{props.services()}</Show>
      </div>
    </div>
  );
}

/** The cards with their titles, as large as on a host where some work is going on. */
const Loading = () => (
  <div class="space-y-4" aria-busy="true" aria-label="Loading the world state">
    <Card title="Waiting" icon={Hourglass} slim />
    <Columns
      capacity={<Placeholder title="Capacity" icon={Gauge} class="min-h-[40rem]" lines={8} />}
      leases={<Placeholder title="Leases" icon={KeyRound} class="min-h-56" lines={2} />}
      agents={<Placeholder title="Running agents" icon={Bot} class="min-h-56" lines={4} />}
      quota={<Placeholder title="Model quota" icon={Coins} class="min-h-96" lines={5} />}
      services={() => <Placeholder title="Shared services" icon={Server} class="min-h-38" lines={2} />}
    />
  </div>
);

const Placeholder = (props: { title: string; icon: Icon; class: string; lines: number }) => (
  <Card title={props.title} icon={props.icon} class={props.class}>
    <div class="space-y-4 pt-1">
      <For each={Array.from({ length: props.lines })}>
        {(_, index) => <Skeleton class={`h-4 ${index() % 2 === 0 ? "w-full" : "w-2/3"}`} />}
      </For>
    </div>
  </Card>
);
