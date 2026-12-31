import { IconAlert } from "@pelen/kit/ui";
import ArrowRight from "lucide-solid/icons/arrow-right";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleDotDashed from "lucide-solid/icons/circle-dot-dashed";
import CircleQuestionMark from "lucide-solid/icons/circle-question-mark";
import CircleSlash from "lucide-solid/icons/circle-slash";
import CircleX from "lucide-solid/icons/circle-x";
import Equal from "lucide-solid/icons/equal";
import Moon from "lucide-solid/icons/moon";
import OctagonX from "lucide-solid/icons/octagon-x";
import PackageCheck from "lucide-solid/icons/package-check";
import Sun from "lucide-solid/icons/sun";
import SunMoon from "lucide-solid/icons/sun-moon";
import ThumbsDown from "lucide-solid/icons/thumbs-down";
import ThumbsUp from "lucide-solid/icons/thumbs-up";
import type {
  CiState,
  ExecutiveSummary,
  SummaryHealth,
  SummaryKpi,
  SummaryShowcase,
} from "../../shared/contracts.ts";
import { type PillLook, TINTS } from "../inspector/looks.tsx";
import type { Outcome } from "./deltas.ts";

export const SUMMARY_STATUS_LOOKS: Record<ExecutiveSummary["status"], PillLook> = {
  shipped: { label: "Shipped", icon: PackageCheck, tint: TINTS.good },
  partial: { label: "Partial", icon: CircleDotDashed, tint: TINTS.warn },
  aborted: { label: "Aborted", icon: OctagonX, tint: TINTS.bad },
};

/** `neutral` says nothing about the number, so it has no badge. */
export const TONE_LOOKS: Record<SummaryKpi["tone"], (PillLook & { edge: string }) | undefined> = {
  neutral: undefined,
  good: { label: "Good", icon: ThumbsUp, tint: TINTS.good, edge: "border-t-success" },
  warn: { label: "Watch", icon: IconAlert, tint: TINTS.warn, edge: "border-t-warning" },
  bad: { label: "Bad", icon: ThumbsDown, tint: TINTS.bad, edge: "border-t-destructive" },
};

export const OUTCOME_LOOKS: Record<Outcome, PillLook & { bar: string }> = {
  improved: { label: "Improved", icon: CircleCheck, tint: TINTS.good, bar: "bg-success" },
  worse: { label: "Worse", icon: IconAlert, tint: TINTS.bad, bar: "bg-destructive" },
  same: { label: "No change", icon: Equal, tint: TINTS.quiet, bar: "bg-primary" },
  changed: { label: "Changed", icon: ArrowRight, tint: TINTS.info, bar: "bg-primary" },
};

export const CI_LOOKS: Record<CiState, PillLook & { text: string; detail?: string }> = {
  passed: { label: "Passed", icon: CircleCheck, tint: TINTS.good, text: "text-success" },
  failed: { label: "Failed", icon: CircleX, tint: TINTS.bad, text: "text-destructive" },
  pending: { label: "Pending", icon: CircleDashed, tint: TINTS.info, text: "text-warning" },
  none: {
    label: "No CI",
    detail: "No workflow applies",
    icon: CircleSlash,
    tint: TINTS.quiet,
    text: "text-muted-foreground",
  },
};

export const HEALTH_LOOKS: Record<SummaryHealth["status"], PillLook> = {
  ok: { label: "OK", icon: CircleCheck, tint: TINTS.good },
  down: { label: "Down", icon: CircleX, tint: TINTS.bad },
  unknown: { label: "Unknown", icon: CircleQuestionMark, tint: TINTS.quiet },
};

export const THEME_LOOKS: Record<SummaryShowcase["theme"], PillLook> = {
  light: { label: "Light", icon: Sun, tint: TINTS.quiet },
  dark: { label: "Dark", icon: Moon, tint: TINTS.quiet },
  any: { label: "Any theme", icon: SunMoon, tint: TINTS.quiet },
};
