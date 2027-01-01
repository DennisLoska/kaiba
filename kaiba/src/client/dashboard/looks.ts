import { IconAlert } from "@pelen/kit/ui";
import Ban from "lucide-solid/icons/ban";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleQuestionMark from "lucide-solid/icons/circle-question-mark";
import CircleX from "lucide-solid/icons/circle-x";
import OctagonAlert from "lucide-solid/icons/octagon-exclamation-point";
import Radio from "lucide-solid/icons/radio";
import Timer from "lucide-solid/icons/timer";
import Unplug from "lucide-solid/icons/unplug";
import type { EpicStatus, WorldQuota, WorldSnapshot } from "../../shared/contracts.ts";
import { type Icon, type PillLook, TINTS } from "../inspector/looks.tsx";
import type { AttentionLevel } from "./epics.ts";
import { POSTGRES_LABELS } from "./world.ts";

interface AttentionLook {
  label: string;
  icon: Icon;
  text: string;
  /** The line at the top of the card that says why. */
  strip: string;
  /** The border of the card. */
  card: string;
}

export const EPIC_STATUS_LOOKS: Record<EpicStatus, PillLook> = {
  planned: { label: "Planned", icon: CircleDashed, tint: TINTS.quiet },
  active: { label: "Active", icon: Radio, tint: TINTS.info },
  blocked: { label: "Blocked", icon: Ban, tint: TINTS.bad },
  closed: { label: "Closed", icon: CircleCheck, tint: TINTS.good },
  failed: { label: "Failed", icon: CircleX, tint: TINTS.bad },
};

/** An octagon and a triangle, as on the road, so the two differ without their color. */
export const ATTENTION_LOOKS: Record<Exclude<AttentionLevel, "none">, AttentionLook> = {
  error: {
    label: "Needs attention",
    icon: OctagonAlert,
    text: "text-destructive",
    strip: "border-destructive/30 bg-destructive/10",
    card: "border-destructive/60",
  },
  warning: {
    label: "Warning",
    icon: IconAlert,
    text: "text-warning",
    strip: "border-warning/30 bg-warning/10",
    card: "border-warning/60",
  },
};

export const POSTGRES_LOOKS: Record<WorldSnapshot["postgres"], PillLook> = {
  accepting: { label: POSTGRES_LABELS.accepting, icon: CircleCheck, tint: TINTS.good },
  rejecting: { label: POSTGRES_LABELS.rejecting, icon: Ban, tint: TINTS.warn },
  "no-response": { label: POSTGRES_LABELS["no-response"], icon: Unplug, tint: TINTS.bad },
  unknown: { label: POSTGRES_LABELS.unknown, icon: CircleQuestionMark, tint: TINTS.quiet },
};

export const QUOTA_LOOKS: Record<WorldQuota["state"], PillLook> = {
  available: { label: "Available", icon: CircleCheck, tint: TINTS.good },
  exhausted: { label: "Exhausted", icon: Timer, tint: TINTS.warn },
  recovered: { label: "Recovered", icon: CircleCheck, tint: TINTS.good },
};
