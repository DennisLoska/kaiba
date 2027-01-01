import { PageHeader, Skeleton } from "@pelen/kit/ui";
import Clock from "lucide-solid/icons/clock";
import { createMemo, For, Match, Show, Switch } from "solid-js";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { latestWorld, serverTime } from "../dashboard/world.ts";
import { formatClock } from "../inspector/format.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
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
import { Leases } from "./Leases.tsx";
import type { WorldPart } from "./parts.ts";
import { Quota } from "./Quota.tsx";
import { Services } from "./Services.tsx";
import { Waiting } from "./Waiting.tsx";

const HOST_PARTS: readonly WorldPart[] = ["cpu", "ram", "disk", "gpu"];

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
  // The short card of the services goes below the shortest column, which is another one there.
  const hasThreeColumns = createMediaQuery("(width >= 96rem)");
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
              <div class={COLUMNS}>
                <div class="grid min-w-0 gap-4 2xl:contents">
                  <Capacity
                    capacity={snapshot().capacity}
                    observed={snapshot().observed}
                    gpus={snapshot().gpus}
                    waits={snapshot().waits}
                    now={serverNow()}
                  />
                  <div class="grid min-w-0 gap-4">
                    <Leases
                      leases={snapshot().leases}
                      waits={snapshot().waits}
                      now={serverNow()}
                      epicIds={epicIds()}
                    />
                    <Show when={hasThreeColumns()}>
                      <Services tmp={snapshot().tmp} postgres={snapshot().postgres} />
                    </Show>
                  </div>
                </div>
                <div class="grid min-w-0 items-start gap-4 md:max-lg:grid-cols-2">
                  <Agents agents={snapshot().agents} />
                  <div class="min-w-0 md:max-lg:row-span-2">
                    <Quota quota={snapshot().quota} now={serverNow()} />
                  </div>
                  <Show when={!hasThreeColumns()}>
                    <Services tmp={snapshot().tmp} postgres={snapshot().postgres} />
                  </Show>
                </div>
              </div>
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

const Loading = () => (
  <div class={COLUMNS} aria-busy="true" aria-label="Loading the world state">
    <For each={["h-96", "h-96", "h-96 lg:max-2xl:hidden"]}>
      {(height) => <Skeleton class={`w-full rounded-xl ${height}`} />}
    </For>
  </div>
);
