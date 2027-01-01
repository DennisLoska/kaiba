import { IconAlert } from "@pelen/kit/ui";
import Ban from "lucide-solid/icons/ban";
import Bot from "lucide-solid/icons/bot";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import CircleX from "lucide-solid/icons/circle-x";
import DraftingCompass from "lucide-solid/icons/drafting-compass";
import FileText from "lucide-solid/icons/file-text";
import Flag from "lucide-solid/icons/flag";
import Flame from "lucide-solid/icons/flame";
import GitMerge from "lucide-solid/icons/git-merge";
import GitPullRequest from "lucide-solid/icons/git-pull-request";
import Handshake from "lucide-solid/icons/handshake";
import Hourglass from "lucide-solid/icons/hourglass";
import Info from "lucide-solid/icons/info";
import KeyRound from "lucide-solid/icons/key-round";
import Layers from "lucide-solid/icons/layers";
import LoaderCircle from "lucide-solid/icons/loader-circle";
import LockOpen from "lucide-solid/icons/lock-open";
import MessageSquare from "lucide-solid/icons/message-square";
import OctagonAlert from "lucide-solid/icons/octagon-exclamation-point";
import Package from "lucide-solid/icons/package";
import Radar from "lucide-solid/icons/radar";
import Rocket from "lucide-solid/icons/rocket";
import Scale from "lucide-solid/icons/scale";
import Server from "lucide-solid/icons/server";
import ShieldCheck from "lucide-solid/icons/shield-check";
import Siren from "lucide-solid/icons/siren";
import SkipForward from "lucide-solid/icons/skip-forward";
import User from "lucide-solid/icons/user";
import Workflow from "lucide-solid/icons/workflow";
import { type Component, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type {
  Actor,
  EventKind,
  FIXED_ACTORS,
  NodeStatus,
  NodeType,
  Provenance,
  Severity,
} from "../../shared/contracts.ts";
import type { WaitLevel } from "../../shared/waits.ts";
import { LEVEL_LABELS } from "../lib/waits.ts";

export type Icon = Component<{
  class?: string;
  "aria-hidden"?: "true";
  "aria-label"?: string;
}>;

/** What a badge needs. Its icon and word say the same as its color. */
export interface PillLook {
  label: string;
  icon: Icon;
  /** A tinted ground with a matching line, for badges and the corner of a card. */
  tint: string;
}

interface StatusLook extends PillLook {
  text: string;
}

/** Every status has its own icon and word, so none depends on its color. */
export const STATUS_LOOKS: Record<NodeStatus, StatusLook> = {
  pending: { label: "Pending", icon: CircleDashed, text: "text-status-pending", tint: "border-status-pending/35 bg-status-pending/10 text-status-pending" },
  running: { label: "Running", icon: LoaderCircle, text: "text-status-running", tint: "border-status-running/40 bg-status-running/10 text-status-running" },
  waiting: { label: "Waiting", icon: Hourglass, text: "text-status-waiting", tint: "border-status-waiting/40 bg-status-waiting/10 text-status-waiting" },
  passed: { label: "Passed", icon: CircleCheck, text: "text-status-passed", tint: "border-status-passed/40 bg-status-passed/10 text-status-passed" },
  merged: { label: "Merged", icon: GitMerge, text: "text-status-merged", tint: "border-status-merged/40 bg-status-merged/10 text-status-merged" },
  failed: { label: "Failed", icon: CircleX, text: "text-status-failed", tint: "border-status-failed/45 bg-status-failed/10 text-status-failed" },
  blocked: { label: "Blocked", icon: Ban, text: "text-status-blocked", tint: "border-dashed border-status-blocked/60 bg-status-blocked/10 text-status-blocked" },
  skipped: { label: "Skipped", icon: SkipForward, text: "text-status-skipped", tint: "border-dashed border-status-skipped/50 bg-status-skipped/5 text-status-skipped" },
};

/** An hourglass, a triangle and an octagon, so the levels differ without their color. */
export const WAIT_LOOKS: Record<WaitLevel, StatusLook> = {
  waiting: { label: LEVEL_LABELS.waiting, icon: Hourglass, text: "text-muted-foreground", tint: "border-border bg-muted/60 text-muted-foreground" },
  warning: { label: LEVEL_LABELS.warning, icon: IconAlert, text: "text-warning", tint: "border-warning/50 bg-warning/10 text-warning" },
  stuck: { label: LEVEL_LABELS.stuck, icon: OctagonAlert, text: "text-destructive", tint: "border-destructive/45 bg-destructive/10 text-destructive" },
};

export const TYPE_LOOKS: Record<NodeType, { label: string; icon: Icon }> = {
  phase: { label: "Phase", icon: Flag },
  scout: { label: "Scout", icon: Radar },
  architect: { label: "Architect", icon: DraftingCompass },
  issue: { label: "Issue", icon: GitPullRequest },
  release: { label: "Release", icon: Package },
  deploy: { label: "Deploy", icon: Rocket },
  acceptance: { label: "Acceptance", icon: ShieldCheck },
};

export const SEVERITY_LOOKS: Record<Severity, { label: string; icon: Icon; text: string }> = {
  info: { label: "Info", icon: Info, text: "text-muted-foreground" },
  warn: { label: "Warning", icon: IconAlert, text: "text-warning" },
  error: { label: "Error", icon: CircleX, text: "text-destructive" },
  critical: { label: "Critical", icon: Siren, text: "text-destructive" },
};

const KIND_ICONS: Record<string, Icon> = {
  epic: Workflow,
  scout: Radar,
  architect: DraftingCompass,
  wave: Layers,
  child: Bot,
  council: Scale,
  ci: ShieldCheck,
  pr: GitPullRequest,
  gate: LockOpen,
  lease: KeyRound,
  hazard: Flame,
  handoff: Handshake,
  summary: FileText,
  release: Package,
  deploy: Rocket,
  acceptance: ShieldCheck,
};

/** The family of an event as an icon, tinted by whether something began or ended. */
export function kindLook(kind: EventKind): { icon: Icon; text: string } {
  const [family = "", step = ""] = kind.split(".");
  const icon = kind === "pr.merged" ? GitMerge : (KIND_ICONS[family] ?? MessageSquare);
  const ended = ["finished", "passed", "merged", "resolved", "closed", "published"].includes(step);
  const began = ["started", "launched", "opened"].includes(step);
  return { icon, text: ended ? "text-success" : began ? "text-info" : "text-muted-foreground" };
}

export const ACTOR_ICONS: Record<(typeof FIXED_ACTORS)[number], Icon> = {
  user: User,
  coordinator: Workflow,
  scout: Radar,
  architect: DraftingCompass,
  council: Scale,
  ci: ShieldCheck,
  github: GitMerge,
  host: Server,
};

export const actorIcon = (actor: Actor): Icon =>
  ACTOR_ICONS[actor as keyof typeof ACTOR_ICONS] ?? Bot;

export const Pill = (props: { look: PillLook; class?: string; iconClass?: string; title?: string }) => (
  <span
    title={props.title}
    class={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-semibold ${props.look.tint} ${props.class ?? ""}`}
  >
    <Dynamic component={props.look.icon} class={`size-3 ${props.iconClass ?? ""}`} aria-hidden="true" />
    {props.look.label}
  </span>
);

export const StatusBadge = (props: { status: NodeStatus; class?: string }) => (
  <Pill look={STATUS_LOOKS[props.status]} class={props.class} />
);

/** Grounds for badges that are not about a node. */
export const TINTS = {
  good: "border-success/40 bg-success/10 text-success",
  info: "border-info/40 bg-info/10 text-info",
  warn: "border-warning/50 bg-warning/10 text-warning",
  bad: "border-destructive/45 bg-destructive/10 text-destructive",
  quiet: "border-border bg-muted/60 text-muted-foreground",
} as const;

const IMPORTED_LOOK: PillLook = {
  label: "Reconstructed from GitHub",
  icon: IconAlert,
  tint: "border-dashed border-warning/60 bg-warning/10 text-warning",
};

/** Shown for an epic that was rebuilt from GitHub, whose history is therefore incomplete. */
export const ProvenanceBadge = (props: { provenance: Provenance }) => (
  <Show when={props.provenance === "imported-github"}>
    <Pill
      look={IMPORTED_LOOK}
      title="The events were rebuilt from issues and pull requests, not recorded live"
    />
  </Show>
);
