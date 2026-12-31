import { PageHeader } from "@pelen/kit/ui";
import { createMemo } from "solid-js";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { useEpics } from "../lib/epics.tsx";
import { EpicList } from "./EpicList.tsx";
import { WorldPanel } from "./WorldPanel.tsx";

export default function DashboardView() {
  const { epics, now } = useEpics();
  const epicIds = createMemo(() => new Set(epics().map(({ epic_id }) => epic_id)));

  return (
    <div class="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 md:px-6">
      <PageHeader
        title="Epics"
        description="Every epic of this host, and what they share right now."
      />
      <ConnectionBanner />
      <div class="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <EpicList />
        <WorldPanel now={now} epicIds={epicIds()} />
      </div>
    </div>
  );
}
