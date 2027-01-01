import CircleCheck from "lucide-solid/icons/circle-check";
import CircleStop from "lucide-solid/icons/circle-stop";
import CircleX from "lucide-solid/icons/circle-x";
import Hourglass from "lucide-solid/icons/hourglass";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import type { DeliveryStatus } from "../../shared/sessions.ts";
import type { Icon } from "./looks.tsx";

export const DELIVERY_LOOKS: Record<DeliveryStatus, { label: string; icon: Icon; tone: string }> = {
  queued: { label: "Waiting", icon: Hourglass, tone: "text-warning" },
  sending: {
    label: "Working on it",
    icon: LoaderCircle,
    tone: "text-info motion-safe:animate-spin",
  },
  delivered: { label: "Delivered", icon: CircleCheck, tone: "text-success" },
  failed: { label: "Failed", icon: CircleX, tone: "text-destructive" },
  stopped: { label: "Stopped", icon: CircleStop, tone: "text-muted-foreground" },
};

/** The kit has no style for a button that is blocked but keeps the focus. */
export const BLOCKABLE = "aria-disabled:cursor-not-allowed aria-disabled:opacity-45";
