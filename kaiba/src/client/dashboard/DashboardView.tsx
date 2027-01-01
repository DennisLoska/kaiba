import { PageHeader } from "@pelen/kit/ui";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { EpicList } from "./EpicList.tsx";

export default function DashboardView() {
  return (
    <div class="mx-auto w-full max-w-[96rem] space-y-5 px-4 py-6 md:px-6">
      <PageHeader
        title="Epics"
        description="Every epic of this host. Those that need attention come first."
      />
      <ConnectionBanner />
      <EpicList />
    </div>
  );
}
