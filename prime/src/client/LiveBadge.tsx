import { Badge } from "@pelen/kit/ui";
import { useLive } from "./lib/live.tsx";

const LOOKS = {
  connecting: { variant: "outline", label: "Connecting" },
  live: { variant: "success", label: "Live" },
  reconnecting: { variant: "warning", label: "Reconnecting" },
} as const;

export function LiveBadge() {
  const { status } = useLive();
  return (
    <Badge role="status" variant={LOOKS[status()].variant}>
      {LOOKS[status()].label}
    </Badge>
  );
}
