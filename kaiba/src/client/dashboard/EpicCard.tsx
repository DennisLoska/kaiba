import Flame from "lucide-solid/icons/flame";
import GitMerge from "lucide-solid/icons/git-merge";
import { createMemo, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicListItem, NodeStatus } from "../../shared/contracts.ts";
import { Pill, ProvenanceBadge, STATUS_LOOKS, TINTS } from "../inspector/looks.tsx";
import { AppLink } from "../lib/navigation.ts";
import { type EpicView, epicPath } from "../lib/route.ts";
import { EPIC_VIEW_TABS, Moment } from "../ui.tsx";
import { type Attention, epicAttention, epicProgress, type Progress } from "./epics.ts";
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

/** The whole card opens the canvas. The links to the other views lie on top of it. */
export function EpicCard(props: { epic: EpicListItem; index: number; now: number }) {
  const progress = createMemo(() => epicProgress(props.epic.nodes));
  const attention = createMemo(() => epicAttention(props.epic, props.now));
  const look = () => {
    const { level } = attention();
    return level === "none" ? undefined : ATTENTION_LOOKS[level];
  };
  const prs = () => props.epic.prs.open + props.epic.prs.merged + props.epic.prs.closed;
  const unpublished = (view: EpicView) => view === "summary" && !props.epic.has_summary;
  return (
    <li class="rise min-w-0" style={{ "--i": props.index }}>
      <article
        data-epic={props.epic.epic_id}
        class={`press lift relative flex h-full flex-col rounded-xl border bg-card p-4 text-card-foreground shadow-sm has-[.epic-title:focus-visible]:ring-2 has-[.epic-title:focus-visible]:ring-ring ${look()?.card ?? "border-border"}`}
      >
        <AttentionStrip attention={attention()} />
        <div class="flex flex-wrap items-center gap-1.5">
          <Pill
            look={EPIC_HEALTH_LOOKS[props.epic.health.state]}
            iconClass={props.epic.health.state === "running" ? "pulse-live" : undefined}
          />
          {/* As a reason for attention, the strip has said it already. */}
          <Show when={props.epic.open_hazards > 0 && !look()}>
            <Pill
              look={{
                icon: Flame,
                tint: TINTS.bad,
                label: `${props.epic.open_hazards} open ${props.epic.open_hazards === 1 ? "hazard" : "hazards"}`,
              }}
            />
          </Show>
          <ProvenanceBadge provenance={props.epic.provenance} />
          <Moment
            ts={props.epic.updated_at}
            prefix="Updated"
            relativeTo={props.now}
            class="ml-auto text-xs text-muted-foreground"
          />
        </div>

        <h2 class="mt-2.5 text-base leading-6 font-semibold tracking-tight">
          <AppLink
            href={epicPath(props.epic.epic_id, "canvas")}
            class="epic-title after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none"
          >
            {props.epic.title}
          </AppLink>
        </h2>
        <p class="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
          <span class="break-all">{props.epic.repo}</span>
          <span aria-hidden="true">·</span>
          <span class="font-mono break-all">{props.epic.epic_id}</span>
          <span aria-hidden="true">·</span>
          <span>
            Phase <span class="font-medium text-foreground">{props.epic.phase}</span>
          </span>
        </p>

        <ProgressLine progress={progress()} class="mt-3.5" />

        <div class="mt-auto flex flex-wrap items-center justify-between gap-x-4 gap-y-2 pt-3">
          <p class="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <GitMerge class="size-3.5" aria-hidden="true" />
            <Show when={prs() > 0} fallback="No pull requests yet">
              <span>
                <span class="font-medium text-foreground tabular-nums">
                  {props.epic.prs.merged} / {prs()}
                </span>{" "}
                PRs merged
              </span>
            </Show>
          </p>
          {/* A phone needs targets that a thumb can hit. */}
          <div class="relative flex gap-1 max-md:-mx-1 max-md:w-full">
            <For each={EPIC_VIEW_TABS}>
              {(link) => (
                <AppLink
                  href={epicPath(props.epic.epic_id, link.view)}
                  aria-label={`${link.label} of ${props.epic.epic_id}`}
                  class={`press inline-flex h-7 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-11 max-md:flex-1 ${unpublished(link.view) ? "text-muted-foreground" : "text-foreground"}`}
                >
                  <Dynamic component={link.icon} class="size-3.5" aria-hidden="true" />
                  <span title={unpublished(link.view) ? "Not published yet" : undefined}>
                    {link.label}
                  </span>
                </AppLink>
              )}
            </For>
          </div>
        </div>
      </article>
    </li>
  );
}

/** Why somebody should look at this epic. */
function AttentionStrip(props: { attention: Attention }) {
  const level = () => (props.attention.level === "none" ? undefined : props.attention.level);
  return (
    <Show when={level()}>
      {(level) => (
        <p
          data-attention={level()}
          class={`-mx-4 -mt-4 mb-3.5 flex items-start gap-2 rounded-t-[calc(var(--radius-xl)-1px)] border-b px-4 py-2 text-sm leading-5 ${ATTENTION_LOOKS[level()].strip}`}
        >
          <Dynamic
            component={ATTENTION_LOOKS[level()].icon}
            class={`mt-0.5 size-4 shrink-0 ${ATTENTION_LOOKS[level()].text}`}
            aria-hidden="true"
          />
          <span class="min-w-0">
            <strong class={`font-semibold ${ATTENTION_LOOKS[level()].text}`}>
              {ATTENTION_LOOKS[level()].label}:
            </strong>{" "}
            {props.attention.reasons.join(", ")}
          </span>
        </p>
      )}
    </Show>
  );
}

/** How far the nodes of an epic are, as a bar in the colors of their status and in words. */
export function ProgressLine(props: { progress: Progress; class?: string }) {
  return (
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
      <p class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Show when={props.progress.total > 0} fallback="No nodes yet">
          <span>
            <span class="font-medium text-foreground tabular-nums">
              {props.progress.done} / {props.progress.total}
            </span>{" "}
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
    </div>
  );
}
