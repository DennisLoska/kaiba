import WifiOff from "lucide-solid/icons/wifi-off";
import { createMemo, Show } from "solid-js";
import { formatClock } from "./inspector/format.ts";
import { useLive } from "./lib/live.tsx";

/** Says that the page is not live any more, and since when. */
export function ConnectionBanner() {
  const { status } = useLive();
  const lostAt = createMemo(() =>
    status() === "reconnecting" ? new Date().toISOString() : undefined,
  );
  return (
    <Show when={lostAt()}>
      {(ts) => (
        <div
          role="status"
          class="spring-in flex items-start gap-3 rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm"
        >
          <WifiOff class="mt-0.5 size-4 shrink-0 text-warning" aria-hidden="true" />
          <p>
            <strong class="font-semibold">No connection since {formatClock(ts())}.</strong> What you
            see may be out of date. Prime keeps trying and then updates this page by itself.
          </p>
        </div>
      )}
    </Show>
  );
}
