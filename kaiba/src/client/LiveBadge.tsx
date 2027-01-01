import { Badge } from "@pelen/kit/ui";
import { Show } from "solid-js";
import { useLive } from "./lib/live.tsx";

const LABELS = { connecting: "Connecting", live: "Live", reconnecting: "Reconnecting" } as const;

/** The ring of `lost` is hollow, so it differs from the orange disc by more than its color. */
const DOTS = {
  live: "bg-success",
  trying: "bg-warning pulse-live",
  lost: "border-2 border-destructive",
} as const;

export function LiveBadge() {
  const { status, lost } = useLive();
  const connection = () => (status() === "live" ? "live" : lost() ? "lost" : "trying");
  const note = () => (connection() === "lost" ? "No connection for 30 seconds" : undefined);
  return (
    <Badge
      role="status"
      variant="outline"
      title={note()}
      class="gap-1.5 rounded-full border-border bg-card/70 px-2 leading-4"
    >
      <span
        data-connection={connection()}
        class={`size-2 shrink-0 rounded-full ${DOTS[connection()]}`}
        aria-hidden="true"
      />
      <span>{LABELS[status()]}</span>
      <Show when={note()}>{(text) => <span class="sr-only">{text()}</span>}</Show>
    </Badge>
  );
}
