import { cn, IconButton } from "@pelen/kit/ui";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createSignal, Show } from "solid-js";
import { useEpics } from "../lib/epics.tsx";
import { useLive } from "../lib/live.tsx";
import { refreshAll, updatedAgo } from "../lib/refresh.ts";

/** Reads everything again, from the agents and GitHub to this page, and says how old the page is. */
export function RefreshButton() {
  const { updatedAt, refetchAll } = useLive();
  const { now } = useEpics();
  const [isBusy, setBusy] = createSignal(false);
  const age = () => {
    const at = updatedAt();
    return at === undefined ? undefined : `Updated ${updatedAgo(at, now())}`;
  };
  const refresh = async () => {
    if (isBusy()) return;
    setBusy(true);
    await refreshAll(refetchAll);
    setBusy(false);
  };
  return (
    <div class="flex items-center">
      <Show when={age()}>
        {(text) => (
          <span class="refresh-age @max-[84rem]/header:hidden" aria-hidden="true">
            {isBusy() ? "Updating" : text()}
          </span>
        )}
      </Show>
      <IconButton
        label="Refresh"
        title={isBusy() ? "Updating" : ["Refresh", age()].filter(Boolean).join(". ")}
        variant="ghost"
        aria-busy={isBusy()}
        // Not disabled, as it would lose the focus.
        aria-disabled={isBusy()}
        class="max-md:size-11"
        onClick={() => void refresh()}
      >
        <RefreshCw class={cn("size-4", isBusy() && "motion-safe:animate-spin")} aria-hidden="true" />
      </IconButton>
    </div>
  );
}
