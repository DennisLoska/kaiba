import { cn } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import ChevronDown from "lucide-solid/icons/chevron-down";
import ExternalLinkIcon from "lucide-solid/icons/external-link";
import Flame from "lucide-solid/icons/flame";
import GitMerge from "lucide-solid/icons/git-merge";
import MessageSquare from "lucide-solid/icons/message-square";
import { createMemo, createSignal, createUniqueId, For, type ParentProps, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicListItem, NodeStatus } from "../../shared/contracts.ts";
import { Pill, ProvenanceBadge, STATUS_LOOKS, TINTS } from "../inspector/looks.tsx";
import { epicColor } from "../lib/epic-color.ts";
import { safeHref } from "../lib/links.ts";
import { AppLink } from "../lib/navigation.ts";
import { epicChatPath, epicPath, nodeChatPath, ORCHESTRATOR } from "../lib/route.ts";
import { EPIC_VIEW_TABS, Moment } from "../ui.tsx";
import { type Attention, epicAttention, epicPercent, epicProgress, type Progress } from "./epics.ts";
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
        style={{ "--epic": epicColor(props.epic.epic_id) }}
        class={cn(
          "relative overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm",
          look()?.card ?? "border-border",
        )}
      >
        <div class="relative flex flex-wrap items-center gap-x-4 gap-y-3 py-3 pr-3 pl-4 transition-colors hover:bg-accent/40 has-[.epic-title:focus-visible]:ring-2 has-[.epic-title:focus-visible]:ring-ring has-[.epic-title:focus-visible]:ring-inset">
          <div class="flex min-w-0 flex-1 items-start gap-3 max-md:basis-full">
            <RepoLogo repo={props.epic.repo} url={props.epic.icon_url} />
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
          <OrchestratorButton epic={props.epic} />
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

/** The logo of the repo. Without one, its first letter in the color of the epic. The name is next to it. */
function RepoLogo(props: { repo: string; url: string | null }) {
  // The address of the one that failed, so a new one gets its chance.
  const [failed, setFailed] = createSignal<string>();
  const initial = () => (/[a-z0-9]/i.exec(props.repo.split("/").at(-1) ?? "")?.[0] ?? "?").toUpperCase();
  return (
    <span class="mt-0.5 flex size-9 shrink-0 items-center justify-center" aria-hidden="true" data-logo="">
      <Show
        when={props.url !== failed() && props.url}
        fallback={
          <span class="flex size-full items-center justify-center rounded-lg bg-[color-mix(in_oklab,var(--epic)_18%,transparent)] text-base font-semibold text-[color-mix(in_oklab,var(--epic)_55%,var(--foreground))]">
            {initial()}
          </span>
        }
      >
        {(url) => (
          <img
            src={url()}
            alt=""
            width="36"
            height="36"
            class="size-full rounded-lg object-contain"
            onError={() => setFailed(url())}
          />
        )}
      </Show>
    </span>
  );
}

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
const BUTTON =
  "press inline-flex h-8 items-center justify-center text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset max-md:h-11";

const Label = () => (
  <>
    <Bot class="size-4" aria-hidden="true" />
    Orchestrator
  </>
);

/** The way to the agent that runs the epic: to its chat, and to its thread in T3 Code. */
function OrchestratorButton(props: { epic: EpicListItem }) {
  const reason = createUniqueId();
  return (
    <div class="relative flex shrink-0">
      <Show
        when={safeHref(props.epic.orchestrator_url)}
        fallback={
          <>
            {/* It keeps the focus, so a keyboard and a screen reader get to the reason, too. */}
            <button
              type="button"
              aria-disabled="true"
              aria-describedby={reason}
              title={NO_ORCHESTRATOR}
              class={`${BUTTON} cursor-not-allowed gap-1.5 rounded-lg border border-dashed border-border px-3 text-muted-foreground opacity-70`}
            >
              <Label />
            </button>
            <span id={reason} class="sr-only">
              {NO_ORCHESTRATOR}
            </span>
          </>
        }
      >
        {(thread) => (
          <div class="flex divide-x divide-primary/30 overflow-hidden rounded-lg border border-primary/40 bg-primary/10">
            <AppLink
              href={nodeChatPath(props.epic.epic_id, ORCHESTRATOR)}
              aria-label={`Orchestrator of ${props.epic.epic_id}`}
              title="Chat with the agent that runs this epic"
              class={`${BUTTON} gap-1.5 px-3 hover:bg-primary/15`}
            >
              <Label />
            </AppLink>
            {/* A thread opens in its own app, so there is no new tab. */}
            <a
              href={thread()}
              aria-label={`Open the orchestrator of ${props.epic.epic_id} in T3 Code`}
              title="Open in T3 Code"
              class={`${BUTTON} w-8 hover:bg-primary/15 max-md:w-11`}
            >
              <ExternalLinkIcon class="size-3.5" aria-hidden="true" />
            </a>
          </div>
        )}
      </Show>
    </div>
  );
}

const LINK =
  "press inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-11 max-md:flex-1 max-md:px-1.5";

/** Everything about the epic that the row does not say, and the ways into it. */
function EpicDetails(props: { id: string; epic: EpicListItem; now: number; hasReason: boolean }) {
  const progress = createMemo(() => epicProgress(props.epic.nodes));
  const prs = () => props.epic.prs.open + props.epic.prs.merged + props.epic.prs.closed;
  const views = EPIC_VIEW_TABS.map((tab) => ({
    ...tab,
    href: () => epicPath(props.epic.epic_id, tab.view),
    isMissing: () => tab.view === "summary" && !props.epic.has_summary,
  }));
  const chat = { label: "Chat", icon: MessageSquare, href: () => epicChatPath(props.epic.epic_id), isMissing: () => false };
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
      {/* A phone has no pointer that could show why the button does nothing. */}
      <Show when={!safeHref(props.epic.orchestrator_url)}>
        <p class="text-xs text-muted-foreground">{NO_ORCHESTRATOR}.</p>
      </Show>

      <div class="-mx-2.5 flex gap-1 max-md:mx-0">
        <For each={[...views.slice(0, 1), chat, ...views.slice(1)]}>
          {(link) => (
            <AppLink
              href={link.href()}
              aria-label={`${link.label} of ${props.epic.epic_id}`}
              class={cn(LINK, link.isMissing() && "text-muted-foreground")}
            >
              <Dynamic component={link.icon} class="size-3.5" aria-hidden="true" />
              <span title={link.isMissing() ? "Not published yet" : undefined}>{link.label}</span>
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
