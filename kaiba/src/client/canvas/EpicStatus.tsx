import { Popover } from "@kobalte/core/popover";
import { cn } from "@pelen/kit/ui";
import Ban from "lucide-solid/icons/ban";
import ChevronDown from "lucide-solid/icons/chevron-down";
import CircleX from "lucide-solid/icons/circle-x";
import ExternalLinkIcon from "lucide-solid/icons/external-link";
import Gauge from "lucide-solid/icons/gauge";
import MessageCircleQuestion from "lucide-solid/icons/message-circle-question-mark";
import OctagonAlert from "lucide-solid/icons/octagon-exclamation-point";
import StepForward from "lucide-solid/icons/step-forward";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Blocker, BlockerKind, EpicHealth, EpicHealthState } from "../../shared/health.ts";
import { EPIC_HEALTH_LOOKS } from "../dashboard/looks.ts";
import type { Icon } from "../inspector/looks.tsx";
import { safeHref } from "../lib/links.ts";
import { elapsedSince } from "../lib/waits.ts";

/** Each kind has its own icon and words, so none depends on its color. */
const BLOCKER_LOOKS: Record<BlockerKind, { label: string; icon: Icon; text: string }> = {
  question: { label: "Has a question", icon: MessageCircleQuestion, text: "text-warning" },
  limit: { label: "Usage limit", icon: Gauge, text: "text-warning" },
  released: { label: "Free to go on", icon: StepForward, text: "text-warning" },
  blocked: { label: "Blocked", icon: Ban, text: "text-destructive" },
  failed: { label: "Failed", icon: CircleX, text: "text-destructive" },
  quiet: { label: "Quiet for too long", icon: OctagonAlert, text: "text-destructive" },
};

/** Whether the epic goes on, in one look. A click shows what stands in its way, and leads there. */
export function EpicStatus(props: {
  health: EpicHealth;
  /** The event whose moment it is, `undefined` while live. */
  seq: number | undefined;
  /** The time that the page shows. */
  now: number;
  /** The short name of a node, such as `#45`. */
  shortNameOf: (node: string) => string | undefined;
  nameOf: (node: string) => string | undefined;
  /** The thread of the coordinator, for a blocker that is no node. */
  coordinatorUrl: string | undefined;
  /** The sources that could not be read, in words. */
  unread: readonly string[];
  onPick: (blocker: Blocker & { node: string }, byKeyboard: boolean) => void;
}) {
  const [isOpen, setOpen] = createSignal(false);
  let picked = false;
  const look = () => EPIC_HEALTH_LOOKS[props.health.state];
  const count = () => `${props.health.done}/${props.health.total}`;
  const oldest = () => props.health.blockers[0];
  const others = () => props.health.blockers.length - 1;
  const shortName = (blocker: Blocker) =>
    blocker.node === null ? "Coordinator" : (props.shortNameOf(blocker.node) ?? blocker.node);
  // A memo, as the clock ticks every second and these words change once a minute.
  const age = createMemo(() => oldest() && elapsedSince(oldest()!.since, props.now));
  const label = () => {
    const { done, total, blockers } = props.health;
    const first = oldest();
    return [
      `Epic status: ${look().label}`,
      `${done} of ${total} done`,
      blockers.length > 0 && `${blockers.length} ${blockers.length === 1 ? "blocker" : "blockers"}`,
      first && `the oldest is ${shortName(first)} for ${age()}`,
    ]
      .filter(Boolean)
      .join(", ");
  };
  const ids = createMemo(() => props.health.blockers.map(({ id }) => id), [], {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  const byId = createMemo(() => new Map(props.health.blockers.map((blocker) => [blocker.id, blocker])));

  return (
    <>
      <Popover open={isOpen()} onOpenChange={setOpen} placement="bottom-start" gutter={10}>
        <Popover.Trigger
          class="epic-status press"
          data-state={props.health.state}
          data-testid="epic-status"
          aria-label={label()}
          title={props.seq === undefined ? "What stands in the way" : `As of event ${props.seq}`}
        >
          <span class={`epic-status-word ${look().tint}`}>
            <Dynamic component={look().icon} class="size-3.5 shrink-0" aria-hidden="true" />
            {look().label}
          </span>
          <span class="epic-status-count">
            {count()}
            <span class="epic-status-bar" aria-hidden="true">
              <span style={{ scale: `${props.health.total > 0 ? props.health.done / props.health.total : 0} 1` }} />
            </span>
          </span>
          <Show when={oldest()}>
            {(blocker) => (
              <span class="epic-status-blocker">
                <Dynamic
                  component={BLOCKER_LOOKS[blocker().kind].icon}
                  class={`size-3.5 shrink-0 ${BLOCKER_LOOKS[blocker().kind].text}`}
                  aria-hidden="true"
                />
                <span class="min-w-0 truncate">{shortName(blocker())}</span>
                <span class="epic-status-age text-muted-foreground">{age()}</span>
                <Show when={others() > 0}>
                  <span class="epic-status-others shrink-0 text-muted-foreground">+{others()}</span>
                </Show>
              </span>
            )}
          </Show>
          <ChevronDown
            class={cn("size-3.5 shrink-0 text-muted-foreground motion-safe:transition-transform", isOpen() && "rotate-180")}
            aria-hidden="true"
          />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            aria-label="What stands in the way"
            class="epic-blockers pelen-scrollbar"
            onCloseAutoFocus={(event) => {
              // The focus is where the blocker has led to.
              if (picked) event.preventDefault();
              picked = false;
            }}
          >
            <p class="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
              {props.health.blockers.length > 0 ? "In the way, the oldest first" : "Nothing stands in the way"}
              <Show when={props.seq !== undefined}>, as of event {props.seq}</Show>
            </p>
            <ul>
              <For each={ids()}>
                {(id) => (
                  <li>
                    <Show when={byId().get(id)}>
                      {(blocker) => (
                        <BlockerRow
                          blocker={blocker()}
                          name={blocker().node === null ? "Coordinator" : (props.nameOf(blocker().node!) ?? blocker().node!)}
                          age={elapsedSince(blocker().since, props.now)}
                          url={blocker().node === null ? props.coordinatorUrl : undefined}
                          onPick={(byKeyboard) => {
                            const { node, ...rest } = blocker();
                            if (node === null) return;
                            picked = true;
                            setOpen(false);
                            props.onPick({ ...rest, node }, byKeyboard);
                          }}
                        />
                      )}
                    </Show>
                  </li>
                )}
              </For>
            </ul>
            <p class="px-2.5 pt-1 pb-1.5 text-xs text-muted-foreground tabular-nums">
              {props.health.done} of {props.health.total} done, {props.health.running} running
            </p>
            <Show when={props.unread.length > 0}>
              <p class="px-2.5 pb-1.5 text-xs text-warning">Could not be read: {props.unread.join(", ")}</p>
            </Show>
          </Popover.Content>
        </Popover.Portal>
      </Popover>
      <StatusNews state={props.health.state} text={`The epic is now: ${look().label}, ${props.health.done} of ${props.health.total} done`} isLive={props.seq === undefined} />
    </>
  );
}

function BlockerRow(props: {
  blocker: Blocker;
  name: string;
  age: string;
  /** Only for the coordinator. */
  url: string | undefined;
  onPick: (byKeyboard: boolean) => void;
}) {
  const look = () => BLOCKER_LOOKS[props.blocker.kind];
  const href = () => safeHref(props.url);
  const content = () => (
    <>
      <Dynamic component={look().icon} class={`mt-0.5 size-4 shrink-0 ${look().text}`} aria-hidden="true" />
      <span class="min-w-0 flex-1">
        <span class="flex items-baseline gap-2">
          <span class="min-w-0 flex-1 truncate text-sm font-medium">{props.name}</span>
          <span class="shrink-0 text-xs text-muted-foreground tabular-nums">{props.age}</span>
        </span>
        <span class="line-clamp-2 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
          <span class={`font-semibold ${look().text}`}>{look().label}</span>
          {": "}
          {props.blocker.summary}
        </span>
      </span>
    </>
  );
  return (
    <Show
      when={props.blocker.node === null}
      fallback={
        <button
          type="button"
          class="epic-blocker press"
          data-blocker={props.blocker.node}
          onClick={(event) => props.onPick(event.detail === 0)}
        >
          {content()}
        </button>
      }
    >
      <Show when={href()} fallback={<div class="epic-blocker is-plain">{content()}</div>}>
        {(href) => (
          <a
            href={href()}
            // A thread opens in its own app, so an empty tab would stay behind.
            target={/^https:/i.test(href()) ? "_blank" : undefined}
            rel="noopener noreferrer"
            title="Open the thread of the coordinator"
            class="epic-blocker press"
          >
            {content()}
            <ExternalLinkIcon class="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </a>
        )}
      </Show>
    </Show>
  );
}

/** Says another status once. What a replay goes through is no news. */
function StatusNews(props: { state: EpicHealthState; text: string; isLive: boolean }) {
  const [news, setNews] = createSignal("");
  let last: EpicHealthState | undefined;
  createEffect(() => {
    const { state, text, isLive } = props;
    if (!isLive) return;
    if (last !== undefined && last !== state) setNews(text);
    last = state;
  });
  return (
    <span role="status" aria-live="polite" class="sr-only" data-testid="status-news">
      {news()}
    </span>
  );
}
