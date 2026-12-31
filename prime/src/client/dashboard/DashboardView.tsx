import { PageHeader } from "@pelen/kit/ui";
import { createMemo } from "solid-js";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { api } from "../lib/api.ts";
import { createLiveQuery } from "../lib/live.tsx";
import { createClock } from "./clock.ts";
import { EpicList } from "./EpicList.tsx";
import { createHostTelemetry, HostMonitors, HostStrip } from "./HostMonitors.tsx";
import { WorldPanel } from "./WorldPanel.tsx";

export default function DashboardView() {
  const list = createLiveQuery(api.epics, (message) => message.type !== "world");
  const epicIds = createMemo(() => new Set(list.data()?.epics.map(({ epic_id }) => epic_id)));
  const host = createHostTelemetry();
  const now = createClock();

  return (
    <div class="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 md:px-6">
      <PageHeader
        title="Epics"
        description="Every epic of this host, and what the host is doing right now."
      />
      <ConnectionBanner />
      <HostStrip host={host} />
      {/* The world comes before the host on a phone, and beside both on a wide screen. */}
      <div class="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem] lg:grid-rows-[auto_1fr]">
        <EpicList list={list} now={now()} />
        <WorldPanel
          now={now}
          epicIds={epicIds()}
          class="lg:col-start-2 lg:row-span-2 lg:row-start-1"
        />
        <HostMonitors host={host} class="lg:col-start-1 lg:row-start-2" />
      </div>
    </div>
  );
}
