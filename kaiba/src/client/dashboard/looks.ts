import Ban from "lucide-solid/icons/ban";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleQuestionMark from "lucide-solid/icons/circle-question-mark";
import CircleX from "lucide-solid/icons/circle-x";
import Radio from "lucide-solid/icons/radio";
import Timer from "lucide-solid/icons/timer";
import Unplug from "lucide-solid/icons/unplug";
import type { EpicStatus, WorldQuota, WorldSnapshot } from "../../shared/contracts.ts";
import { type PillLook, TINTS } from "../inspector/looks.tsx";

export const EPIC_STATUS_LOOKS: Record<EpicStatus, PillLook> = {
  planned: { label: "Planned", icon: CircleDashed, tint: TINTS.quiet },
  active: { label: "Active", icon: Radio, tint: TINTS.info },
  blocked: { label: "Blocked", icon: Ban, tint: TINTS.bad },
  closed: { label: "Closed", icon: CircleCheck, tint: TINTS.good },
  failed: { label: "Failed", icon: CircleX, tint: TINTS.bad },
};

export const POSTGRES_LOOKS: Record<WorldSnapshot["postgres"], PillLook> = {
  accepting: { label: "Accepting", icon: CircleCheck, tint: TINTS.good },
  rejecting: { label: "Rejecting", icon: Ban, tint: TINTS.warn },
  "no-response": { label: "No response", icon: Unplug, tint: TINTS.bad },
  unknown: { label: "Unknown", icon: CircleQuestionMark, tint: TINTS.quiet },
};

export const QUOTA_LOOKS: Record<WorldQuota["state"], PillLook> = {
  available: { label: "Available", icon: CircleCheck, tint: TINTS.good },
  exhausted: { label: "Exhausted", icon: Timer, tint: TINTS.warn },
  recovered: { label: "Recovered", icon: CircleCheck, tint: TINTS.good },
};
