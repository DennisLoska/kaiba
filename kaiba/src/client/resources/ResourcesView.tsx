import { PageHeader } from "@pelen/kit/ui";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import { HostMonitors } from "./HostMonitors.tsx";

export default function ResourcesView() {
  return (
    <div class="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 md:px-6">
      <PageHeader
        title="Resources"
        description="The processor, memory, graphics cards and storage of this host, live."
      />
      <ConnectionBanner />
      <HostMonitors />
    </div>
  );
}
