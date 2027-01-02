import { cn } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import ChevronDown from "lucide-solid/icons/chevron-down";
import FileText from "lucide-solid/icons/file-text";
import Flame from "lucide-solid/icons/flame";
import GitMerge from "lucide-solid/icons/git-merge";
import { createMemo, createUniqueId, For, type ParentProps, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicListItem, NodeStatus } from "../../shared/contracts.ts";
import { Pill, ProvenanceBadge, STATUS_LOOKS, TINTS } from "../inspector/looks.tsx";
import { epicColor } from "../lib/epic-color.ts";
import { safeHref } from "../lib/links.ts";
import { AppLink } from "../lib/navigation.ts";
import { ProjectIcon } from "../lib/project-icon.tsx";
import { epicPath, nodeChatPath, ORCHESTRATOR } from "../lib/route.ts";
import { EPIC_VIEW_TABS, Moment } from "../ui.tsx";
import { type Attention, cardProgress, epicAttention, epicPercent, type Progress } from "./epics.ts";
import { ATTENTION_LOOKS, EPIC_HEALTH_LOOKS } from "./looks.ts";

const PART_FILLS: Partial<Record<NodeStatus, string>> = {
  merged: "bg-status-merged",
  passed: "bg-status-passed",
  running: "bg-status-running pulse-live",
  waiting: "bg-status-waiting",
  blocked: "bg-status-blocked",
  failed: "bg-status-failed",
  pending: "bg-status-pending/25",
};

/** One epic as a row. A click on the row opens the rest. Its buttons lie on top of it. */
export function EpicCard(props: {
  epic: EpicListItem;
  index: number;
  now: number;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const details = createUniqueId();
  const attention = createMemo(() => epicAttention(props.epic, props.now));
  const look = () => {
    const { level } = attention();
    return level === "none" ? undefined : ATTENTION_LOOKS[level];
  };
  return (
    <li class="rise min-w-0" style={{ "--i": props.index }}>
      <article
        data-epic={props.epic.epic_id}
        // Only the keys of the list bring the focus to a card.
        tabindex="-1"
        style={{ "--epic": epicColor(props.epic.epic_id) }}
        class={cn(
          "relative overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm",
          "focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          look()?.card ?? "border-border",
        )}
      >
        <div class="relative flex flex-wrap items-center gap-x-4 gap-y-3 py-3 pr-3 pl-4 transition-colors hover:bg-accent/40 has-[.epic-title:focus-visible]:ring-2 has-[.epic-title:focus-visible]:ring-ring has-[.epic-title:focus-visible]:ring-inset">
          <div class="flex min-w-0 flex-1 items-start gap-3 max-md:basis-full">
            <ProjectIcon
              epicId={props.epic.epic_id}
              repo={props.epic.repo}
              url={props.epic.icon_url}
              size={36}
              decorative
              class="mt-0.5"
            />
            <div class="min-w-0 flex-1">
              <h3 class="text-sm leading-5 font-semibold tracking-tight">
                <button
                  type="button"
                  aria-expanded={props.isOpen}
                  aria-controls={props.isOpen ? details : undefined}
                  onClick={() => props.onToggle()}
                  class="epic-title block cursor-pointer text-left after:absolute after:inset-0 focus-visible:outline-none"
                >
                  <span class={cn("[overflow-wrap:anywhere]", !props.isOpen && "line-clamp-2")}>{props.epic.title}</span>
                </button>
              </h3>
              <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                <Pill
                  look={EPIC_HEALTH_LOOKS[props.epic.health.state]}
                  iconClass={props.epic.health.state === "running" ? "pulse-live" : undefined}
                />
                <span class="break-all">{props.epic.repo}</span>
              </p>
              <AttentionLine attention={attention()} />
            </div>
            <Chevron isOpen={props.isOpen} class="md:hidden" />
          </div>
          <PercentBar epic={props.epic} class="w-36 max-md:w-auto max-md:flex-1" />
          <EpicActions epic={props.epic} />
          <Chevron isOpen={props.isOpen} class="max-md:hidden" />
        </div>
        <Show when={props.isOpen}>
          <EpicDetails id={details} epic={props.epic} now={props.now} hasReason={look() !== undefined} />
        </Show>
        {/* The last one, so it lies over the color of a row under the pointer. */}
        <span class="pointer-events-none absolute inset-y-0 left-0 w-1 bg-(--epic)" aria-hidden="true" />
      </article>
    </li>
  );
}

const Chevron = (props: { isOpen: boolean; class: string }) => (
  <ChevronDown
    class={cn(
      "size-4 shrink-0 text-muted-foreground motion-safe:transition-transform",
      props.isOpen && "rotate-180",
      props.class,
    )}
    aria-hidden="true"
  />
);

/** Why somebody should look at this epic. */
function AttentionLine(props: { attention: Attention }) {
  const level = () => (props.attention.level === "none" ? undefined : props.attention.level);
  return (
    <Show when={level()}>
      {(level) => (
        <p data-attention={level()} class="mt-1.5 flex items-start gap-1.5 text-xs leading-4">
          <Dynamic
            component={ATTENTION_LOOKS[level()].icon}
            class={`mt-px size-3.5 shrink-0 ${ATTENTION_LOOKS[level()].text}`}
            aria-hidden="true"
          />
          <span class="min-w-0 [overflow-wrap:anywhere]">
            <strong class={`font-semibold ${ATTENTION_LOOKS[level()].text}`}>{ATTENTION_LOOKS[level()].label}:</strong>{" "}
            {props.attention.reasons.join(", ")}
          </span>
        </p>
      )}
    </Show>
  );
}

function PercentBar(props: { epic: EpicListItem; class?: string }) {
  const percent = createMemo(() => epicPercent(props.epic));
  return (
    <div class={cn("flex items-center gap-2.5", props.class)}>
      <div
        role="progressbar"
        aria-label={`Progress of ${props.epic.epic_id}`}
        aria-valuenow={percent()}
        aria-valuemin={0}
        aria-valuemax={100}
        class="h-1.5 flex-1 overflow-hidden rounded-full bg-muted-foreground/15"
      >
        <div
          class="h-full rounded-full bg-(--epic) motion-safe:transition-[width] motion-safe:duration-300"
          style={{ width: `${percent()}%` }}
        />
      </div>
      {/* As wide as "100%", so the bars of all rows are equally long. */}
      <span class="w-9 text-right text-xs font-medium tabular-nums">{percent()}%</span>
    </div>
  );
}

const NO_ORCHESTRATOR = "No agent is known to run this epic";
const NO_SUMMARY = "No summary published yet";
const ACTION =
  "press inline-flex size-8 items-center justify-center rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset max-md:size-11";

/** The two ways into an epic that are worth a button of their own: to the agent that runs it, and to its summary. */
function EpicActions(props: { epic: EpicListItem }) {
  const id = props.epic.epic_id;
  return (
    // Above the button of the row, which covers all of it.
    <div
      role="group"
      aria-label={`Open ${id}`}
      // No padding on a phone, where the row is as high as these buttons and its placeholder.
      class="relative flex shrink-0 items-center gap-0.5 rounded-lg border border-border bg-card/60 p-0.5 max-md:p-0"
    >
      <Action
        icon={Bot}
        label={`Orchestrator of ${id}`}
        title="Orchestrator chat"
        href={nodeChatPath(id, ORCHESTRATOR)}
        reason={safeHref(props.epic.orchestrator_url) ? undefined : NO_ORCHESTRATOR}
      />
      <Action
        icon={FileText}
        label={`Summary of ${id}`}
        title="Summary"
        href={epicPath(id, "summary")}
        reason={props.epic.has_summary ? undefined : NO_SUMMARY}
      />
    </div>
  );
}

/** An icon that leads somewhere, or says why it cannot. */
function Action(props: { icon: typeof Bot; label: string; title: string; href: string; reason: string | undefined }) {
  const reason = createUniqueId();
  const icon = () => <Dynamic component={props.icon} class="size-4" aria-hidden="true" />;
  return (
    <Show
      when={props.reason}
      fallback={
        <AppLink
          href={props.href}
          aria-label={props.label}
          title={props.title}
          class={`${ACTION} text-muted-foreground hover:bg-accent hover:text-foreground`}
        >
          {icon()}
        </AppLink>
      }
    >
      {/* It keeps the focus, so a keyboard and a screen reader get to the reason, too. */}
      <button
        type="button"
        aria-label={props.label}
        aria-disabled="true"
        aria-describedby={reason}
        title={props.reason}
        class={`${ACTION} cursor-not-allowed text-muted-foreground/40`}
      >
        {icon()}
      </button>
      <span id={reason} class="sr-only">
        {props.reason}
      </span>
    </Show>
  );
}

const LINK =
  "press inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-11 max-md:flex-1 max-md:px-1.5";

/** Everything about the epic that the row does not say, and the ways into it. */
function EpicDetails(props: { id: string; epic: EpicListItem; now: number; hasReason: boolean }) {
  const progress = createMemo(() => cardProgress(props.epic));
  const prs = () => props.epic.prs.open + props.epic.prs.merged + props.epic.prs.closed;
  /** The chat and the summary are the buttons of the row. */
  const views = EPIC_VIEW_TABS.filter(({ view }) => view !== "summary");
  return (
    <div id={props.id} class="space-y-3 border-t border-border py-3 pr-3 pl-4 md:pl-16">
      {/* As a reason for attention, the row has said it already. */}
      <Show when={props.epic.provenance === "imported-github" || (props.epic.open_hazards > 0 && !props.hasReason)}>
        <div class="flex flex-wrap gap-1.5">
          <Show when={props.epic.open_hazards > 0 && !props.hasReason}>
            <Pill
              look={{
                icon: Flame,
                tint: TINTS.bad,
                label: `${props.epic.open_hazards} open ${props.epic.open_hazards === 1 ? "hazard" : "hazards"}`,
              }}
            />
          </Show>
          <ProvenanceBadge provenance={props.epic.provenance} />
        </div>
      </Show>

      <ProgressCounts progress={progress()} />
      <p class="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span class="inline-flex items-center gap-1.5">
          <GitMerge class="size-3.5" aria-hidden="true" />
          <Show when={prs() > 0} fallback="No pull requests yet">
            <span>
              <Strong>
                {props.epic.prs.merged} / {prs()}
              </Strong>{" "}
              PRs merged
            </span>
          </Show>
        </span>
        <span>
          Phase <Strong>{props.epic.phase}</Strong>
        </span>
        <Moment ts={props.epic.updated_at} prefix="Updated" relativeTo={props.now} />
        <span class="font-mono break-all">{props.epic.epic_id}</span>
      </p>
      {/* A phone has no pointer that could show why a button does nothing. */}
      <Show when={!safeHref(props.epic.orchestrator_url) || !props.epic.has_summary}>
        <p class="text-xs text-muted-foreground">
          {[safeHref(props.epic.orchestrator_url) ? "" : `${NO_ORCHESTRATOR}.`, props.epic.has_summary ? "" : `${NO_SUMMARY}.`]
            .filter(Boolean)
            .join(" ")}
        </p>
      </Show>

      <div class="-mx-2.5 flex gap-1 max-md:mx-0">
        <For each={views}>
          {({ view, label, icon }) => (
            <AppLink href={epicPath(props.epic.epic_id, view)} aria-label={`${label} of ${props.epic.epic_id}`} class={LINK}>
              <Dynamic component={icon} class="size-3.5" aria-hidden="true" />
              {label}
            </AppLink>
          )}
        </For>
      </div>
    </div>
  );
}

const Strong = (props: ParentProps) => <span class="font-medium text-foreground tabular-nums">{props.children}</span>;

/** How far the nodes of an epic are, as a bar in the colors of their status and in words. */
export const ProgressLine = (props: { progress: Progress; class?: string }) => (
  <div class={props.class}>
    <div class="flex h-2 gap-0.5 overflow-hidden rounded-full bg-muted-foreground/15" aria-hidden="true">
      <For each={props.progress.parts}>
        {({ status, count }) => (
          <span
            class={`min-w-1 rounded-[2px] transition-[flex-grow] duration-300 motion-reduce:transition-none ${PART_FILLS[status]}`}
            style={{ "flex-grow": count, "flex-basis": 0 }}
          />
        )}
      </For>
    </div>
    <ProgressCounts progress={props.progress} class="mt-2" />
  </div>
);

const ProgressCounts = (props: { progress: Progress; class?: string }) => (
  <p class={cn("flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground", props.class)}>
    <Show when={props.progress.total > 0} fallback="No nodes yet">
      <span>
        <Strong>
          {props.progress.done} / {props.progress.total}
        </Strong>{" "}
        nodes done
      </span>
    </Show>
    <For each={props.progress.parts}>
      {({ status, count }) => (
        <span class="inline-flex items-center gap-1">
          <Dynamic
            component={STATUS_LOOKS[status].icon}
            class={`size-3 ${STATUS_LOOKS[status].text}`}
            aria-hidden="true"
          />
          <span class="tabular-nums">{count}</span> {STATUS_LOOKS[status].label.toLowerCase()}
        </span>
      )}
    </For>
    <Show when={props.progress.skipped > 0}>
      <span class="tabular-nums">{props.progress.skipped} skipped</span>
    </Show>
  </p>
);
