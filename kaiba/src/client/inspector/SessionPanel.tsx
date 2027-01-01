import { Button, Skeleton } from "@pelen/kit/ui";
import ChevronDown from "lucide-solid/icons/chevron-down";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
  onMount,
  type ParentProps,
  Show,
} from "solid-js";
import type { Hazard } from "../../shared/contracts.ts";
import type { AgentSession, SessionEntry, SessionState } from "../../shared/sessions.ts";
import { createLiveQuery } from "../lib/live.tsx";
import { openSessionStream, type SessionStreamStatus, sessionApi } from "../lib/sessions.ts";
import { toggleSet } from "../lib/util.ts";
import type { Timeline } from "../replay/timeline.ts";
import { ContextCard } from "./ContextCard.tsx";
import { nodeContext, nowOf } from "./context.ts";
import { createMediaQuery } from "./motion.ts";
import { SessionComposer } from "./SessionComposer.tsx";
import { SessionLog } from "./SessionLog.tsx";
import { SessionPicker } from "./SessionPicker.tsx";
import {
  ACTIVITY_LABELS,
  type Activity,
  activityOf,
  defaultSession,
  MATCH_LABELS,
  mergeEntries,
  otherInUse,
  PROVIDER_LABELS,
} from "./session-model.ts";
import "./session.css";

/** Some changes of a session come without an event of the epic. */
const RELOAD_MS = 30_000;

const DOTS: Record<Activity, string> = {
  sending: "bg-info pulse-live",
  held: "bg-success pulse-live",
  free: "bg-muted-foreground/50",
  unknown: "border border-muted-foreground",
};

/** The agents of one node: what they do, and a way to talk to them. Lives as long as its node shows. */
export function SessionPanel(props: {
  epicId: string;
  nodeId: string;
  timeline: Timeline;
  /** The hazards now, also during a replay. */
  hazards: readonly Hazard[];
  /** Whether the user can see it. */
  isActive: boolean;
  /** Whether the canvas shows an earlier moment. */
  isReplay: boolean;
}) {
  const cardId = createUniqueId();
  let root!: HTMLDivElement;
  const focusInspector = () => root.closest<HTMLElement>(".inspector")?.focus({ preventScroll: true });
  onMount(() => onFocusRemoved(root, focusInspector));

  const query = createLiveQuery(
    () => sessionApi.list(props.epicId, props.nodeId),
    (message) =>
      message.type !== "world" &&
      message.data.epic_id === props.epicId &&
      (message.type === "epic.changed" || message.data.node === props.nodeId),
  );
  const isVisible = createPageVisible();
  const isShown = createMemo(() => props.isActive && isVisible());
  const timer = setInterval(() => isShown() && query.refetch(), RELOAD_MS);
  onCleanup(() => clearInterval(timer));
  // The list may have waited for hours behind another tab.
  createEffect(on(isShown, (shown) => shown && query.refetch(), { defer: true }));

  /** As it was when it was chosen. */
  const [choice, setChoice] = createSignal<AgentSession>();
  const chosenId = () => choice()?.id;
  const [entries, setEntries] = createSignal<readonly SessionEntry[]>([]);
  const [state, setState] = createSignal<SessionState>();
  const [status, setStatus] = createSignal<SessionStreamStatus>("connecting");
  const [agreed, setAgreed] = createSignal<ReadonlySet<string>>(new Set());
  const [isCardOpen, setIsCardOpen] = createSignal(!createMediaQuery("(width < 48rem)")());

  const choose = (session: AgentSession) => {
    if (session.id === chosenId()) return;
    batch(() => {
      setChoice(session);
      setEntries([]);
      setState();
    });
  };
  const agree = (id: string) => setAgreed((before) => toggleSet(before, id, true));
  const sessions = () => query.data() ?? [];
  // Only while nothing is chosen. A later switch could send a message to another agent.
  createEffect(() => {
    const first = defaultSession(sessions());
    if (chosenId() === undefined && first) choose(first);
  });
  /** As it was last known, also after it left the list. */
  const chosen = createMemo<AgentSession | undefined>((before) => {
    const id = chosenId();
    return sessions().find((each) => each.id === id) ?? (before?.id === id ? before : choice());
  });
  const hasLeft = () => !sessions().some(({ id }) => id === chosenId());

  const streamId = createMemo(() => (isShown() ? chosenId() : undefined));
  createEffect(
    on(streamId, (id) => {
      if (id === undefined) return;
      // The stream only reports changes.
      setStatus("connecting");
      onCleanup(
        openSessionStream(id, {
          onEntries: (update) => setEntries((before) => mergeEntries(before, update)),
          onState: setState,
          onStatus: setStatus,
          onMissing: query.refetch,
        }),
      );
    }),
  );

  const isSending = () => state()?.deliveries.some((each) => each.status === "sending") ?? false;
  /** The stream knows it sooner than the list. */
  const held = () => (state() ?? chosen())?.held ?? null;
  const activity = () => activityOf(held(), isSending());
  const isMention = () => chosen()?.matchType === "mention";
  const isNodeAgent = () => chosen()?.matchType === "thread";
  const other = createMemo(() => {
    const session = chosen();
    if (!session || isSending()) return undefined;
    return otherInUse(sessions(), { ...session, held: held() });
  });

  const context = createMemo(() => nodeContext(props.timeline, props.nodeId, props.hazards));
  const now = () => {
    const known = context();
    const isWorking = !isMention() && (isSending() || held() === true);
    return known && nowOf(known, entries(), isWorking);
  };
  const threadUrl = () =>
    isNodeAgent() ? props.timeline.latest?.nodes[props.nodeId]?.thread?.url : undefined;

  const agent = () => {
    const session = chosen();
    return session ? PROVIDER_LABELS[session.provider] : undefined;
  };
  const card = (isAlone: boolean) => (
    <Show when={context()}>
      {(known) => (
        <ContextCard
          id={cardId}
          context={known()}
          now={now()}
          agent={agent()}
          activity={chosen() ? ACTIVITY_LABELS[activity()] : undefined}
          isNodeAgent={isNodeAgent()}
          isAlone={isAlone}
        />
      )}
    </Show>
  );
  const loadFailed = () => (
    <Show when={query.error() !== undefined}>
      <Notice action="Try again" onAction={query.refetch}>
        The sessions could not be loaded.
      </Notice>
    </Show>
  );

  return (
    <div ref={root} class="session-panel flex min-h-0 flex-1 flex-col">
      <Show when={props.isReplay}>
        <Notice>This is live. The canvas shows an earlier moment.</Notice>
      </Show>
      {loadFailed()}
      <Show
        when={chosen()}
        fallback={
          <>
            <Show when={query.data() === undefined && query.error() === undefined}>
              <div class="space-y-2 p-4" aria-hidden="true">
                <Skeleton class="h-8 w-full" />
                <Skeleton class="h-4 w-2/3" />
              </div>
            </Show>
            <Show when={query.data()?.length === 0}>
              <p class="mx-4 mt-4 rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                No agent session found for this node.
              </p>
            </Show>
            {card(true)}
          </>
        }
      >
        {(session) => (
          <>
            <div class="shrink-0 border-b border-border px-4 py-2">
              <div class="flex items-center gap-1.5">
                <div class="min-w-0 flex-1">
                  <SessionPicker
                    sessions={sessions()}
                    chosen={session()}
                    activity={activity()}
                    role={context()?.role}
                    onPick={(picked) => {
                      agree(picked.id);
                      choose(picked);
                    }}
                  />
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  class="-mr-2 shrink-0 gap-1 px-2 text-xs text-muted-foreground"
                  aria-expanded={isCardOpen()}
                  aria-controls={isCardOpen() ? cardId : undefined}
                  onClick={() => setIsCardOpen((open) => !open)}
                >
                  Details
                  <ChevronDown
                    class={`size-3.5 transition-transform motion-reduce:transition-none ${isCardOpen() ? "rotate-180" : ""}`}
                    aria-hidden="true"
                  />
                </Button>
              </div>
              <p class="mt-1 flex items-center gap-1.5 text-[11px] leading-4 text-muted-foreground">
                <span class={`size-2 shrink-0 rounded-full ${DOTS[activity()]}`} aria-hidden="true" />
                <span
                  class="font-medium text-foreground"
                  data-testid="session-state"
                  title={
                    activity() === "held"
                      ? "A program has this session open. It may be working or waiting."
                      : undefined
                  }
                >
                  {ACTIVITY_LABELS[activity()]}
                </span>
                <span aria-hidden="true">·</span>
                <span class={`truncate ${isMention() ? "font-medium text-warning" : ""}`}>
                  {MATCH_LABELS[session().matchType]}
                </span>
              </p>
            </div>
            <Show when={query.data() !== undefined && hasLeft()}>
              <Notice>This session is no longer listed for this node.</Notice>
            </Show>
            <Show when={other()}>
              {(held) => (
                <Notice action="Show it" onAction={() => choose(held())}>
                  Another session of this node is in use.
                </Notice>
              )}
            </Show>
            <Show when={isCardOpen()}>{card(false)}</Show>
            {/* Keyed, so the place in the log and the focus never carry over to another session. */}
            <Show when={chosenId()} keyed>
              <SessionLog
                entries={entries()}
                status={status()}
                agent={PROVIDER_LABELS[session().provider]}
                isSending={isSending()}
              />
              <SessionComposer
                session={session()}
                state={state()}
                needsConsent={isMention() && !agreed().has(session().id)}
                onConsent={() => agree(session().id)}
                threadUrl={threadUrl()}
                focusInspector={focusInspector}
                onMissing={query.refetch}
              />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}

const Notice = (props: ParentProps<{ action?: string; onAction?: () => void }>) => (
  <p class="flex shrink-0 flex-wrap items-center gap-x-2 border-b border-border bg-info/10 px-4 py-1.5 text-xs leading-4">
    {props.children}
    <Show when={props.action}>
      <Button
        variant="link"
        size="sm"
        class="h-auto p-0 text-xs underline"
        onClick={() => props.onAction?.()}
      >
        {props.action}
      </Button>
    </Show>
  </p>
);

/**
 * Calls `onRemoved` when the element with the focus is taken out of `root`, by a click on it or by the
 * server. The browser then gives the focus to the body, where the next letters move the canvas.
 */
function onFocusRemoved(root: HTMLElement, onRemoved: () => void): void {
  let focused: Element | undefined;
  root.addEventListener("focusin", ({ target }) => (focused = target as Element));
  root.addEventListener("focusout", ({ target }) => {
    // A removal can send this event too, so only the time after it tells whether the user has left.
    queueMicrotask(() => {
      if (root.contains(target as Element) && document.activeElement !== target && focused === target) {
        focused = undefined;
      }
    });
  });
  const observer = new MutationObserver(() => {
    if (!focused || root.contains(focused)) return;
    focused = undefined;
    if (document.activeElement === document.body) onRemoved();
  });
  observer.observe(root, { childList: true, subtree: true });
  onCleanup(() => observer.disconnect());
}

function createPageVisible() {
  const isVisible = () => document.visibilityState === "visible";
  const [visible, setVisible] = createSignal(isVisible());
  const update = () => setVisible(isVisible());
  document.addEventListener("visibilitychange", update);
  onCleanup(() => document.removeEventListener("visibilitychange", update));
  return visible;
}
