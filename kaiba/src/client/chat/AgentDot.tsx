import Ban from "lucide-solid/icons/ban";
import CircleCheck from "lucide-solid/icons/circle-check";
import CircleX from "lucide-solid/icons/circle-x";
import Gauge from "lucide-solid/icons/gauge";
import Hourglass from "lucide-solid/icons/hourglass";
import MessageCircleQuestion from "lucide-solid/icons/message-circle-question-mark";
import OctagonAlert from "lucide-solid/icons/octagon-exclamation-point";
import { Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Icon } from "../inspector/looks.tsx";
import type { AgentPhase } from "./conversations.ts";

export const PHASE_LOOKS: Record<AgentPhase, { label: string; text: string; icon?: Icon }> = {
  asking: { label: "Has a question", text: "text-warning", icon: MessageCircleQuestion },
  failed: { label: "Failed", text: "text-destructive", icon: CircleX },
  limited: { label: "Quota used up", text: "text-warning", icon: Gauge },
  blocked: { label: "Blocked", text: "text-destructive", icon: Ban },
  stuck: { label: "Stuck", text: "text-destructive", icon: OctagonAlert },
  working: { label: "Working", text: "text-info" },
  waiting: { label: "Waiting", text: "text-muted-foreground", icon: Hourglass },
  idle: { label: "Idle", text: "text-muted-foreground" },
  done: { label: "Done", text: "text-success", icon: CircleCheck },
};

/** What an agent does, as a picture. The word is always next to it. */
export function AgentDot(props: { phase: AgentPhase; class?: string }) {
  const look = () => PHASE_LOOKS[props.phase];
  return (
    <span class={`grid size-4 shrink-0 place-items-center ${look().text} ${props.class ?? ""}`} aria-hidden="true">
      <Show when={look().icon} fallback={<span class="agent-dot" data-live={props.phase === "working" ? "" : undefined} />}>
        {(icon) => <Dynamic component={icon()} class="size-4" />}
      </Show>
    </span>
  );
}
