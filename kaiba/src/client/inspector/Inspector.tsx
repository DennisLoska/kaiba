import { IconButton } from "@pelen/kit/ui";
import X from "lucide-solid/icons/x";
import {
  batch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import type { EpicEvent, EpicNode, Hazard } from "../../shared/contracts.ts";
import { browserStore } from "../canvas/storage.ts";
import { issueNumber, shortName } from "../lib/nodes.ts";
import { toggleSet } from "../lib/util.ts";
import type { EpicData } from "../replay/epic-data.ts";
import { observedNode } from "../replay/observed.ts";
import type { Timeline } from "../replay/timeline.ts";
import { PanelGroup } from "../ui.tsx";
import { EventFacts, TimelineEntry } from "./EventEntry.tsx";
import { firstAfter, scrollToReveal } from "./events.ts";
import { Fold, isFoldOpen, setFold } from "./Fold.tsx";
import "./inspector.css";
import { StatusBadge, TYPE_LOOKS } from "./looks.tsx";
import { createMediaQuery } from "./motion.ts";
import { NodeChat } from "./NodeChat.tsx";
import { ChatButton, HazardList, KeyFacts, NodeDetails, NowLine } from "./NodeOverview.tsx";
import { differenceInWords, nowInWords, startsAfter } from "./now.ts";
import { ResizeHandle } from "./ResizeHandle.tsx";
import { canHaveAgent } from "./session-model.ts";
import { attachSheetDrag } from "./sheet-drag.ts";
import type { NodeView } from "./view.ts";
import { fitWidth, loadWidths, saveWidths, widestIn, type Widths } from "./width.ts";

/**
 * Moves keyboard focus into the inspector on open, returns it on close, and handles Escape while
 * focus is inside `root` or on `document.body`.
 */
export function createInspectorFocus(options: {
  root: () => HTMLElement | undefined;
  inspector: () => HTMLElement | undefined;
  onEscape: () => void;
  onKeyDown?: (event: KeyboardEvent) => void;
}) {
  onMount(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        const focus = event.target as HTMLElement;
        if (focus === document.body || options.root()?.contains(focus)) options.onEscape();
        return;
      }
      options.onKeyDown?.(event);
    };
    window.addEventListener("keydown", handle);
    onCleanup(() => window.removeEventListener("keydown", handle));
  });
  return {
    focusInspector: () => options.inspector()?.focus({ preventScroll: true }),
    returnFocus: (target: HTMLElement | null | undefined) => {
      if (options.inspector()?.contains(document.activeElement)) {
        target?.focus({ preventScroll: true });
      }
    },
  };
}

/** What the inspector shows: a node, an event, or an event together with its node. */
export interface Selection {
  node?: string;
  seq?: number;
}

export interface InspectorProps {
  epicId: string;
  selection: Selection | undefined;
  /** Of the chosen node. The caller keeps it, for example in the address. */
  view: NodeView;
  onView: (view: NodeView) => void;
  timeline: Timeline;
  /** The moment that the page shows. */
  seq: number;
  /** The hazards at that moment. */
  hazards: readonly Hazard[];
  /** The hazards now, whatever moment the page shows. */
  latestHazards: readonly Hazard[];
  /** What is known beside the history, which is also that of now. */
  data: Pick<EpicData, "waits" | "waitMessages" | "truth" | "health" | "refetch">;
  /** The time that the page shows, on the clock of the server. */
  now: number;
  onClose: () => void;
  onPickEvent: (event: EpicEvent) => void;
  ref?: (element: HTMLElement) => void;
}

/**
 * What is known about a node, or the chat with its agent. It slides over the right side, or up from the bottom
 * on a phone. The page behind stays usable.
 */
export function Inspector(props: InspectorProps) {
  const titleId = createUniqueId();
  const isPhone = createMediaQuery("(width < 48rem)");
  // What was open stays visible while the drawer closes.
  const [shown, setShown] = createSignal<Selection>({});
  const [shownView, setShownView] = createSignal<NodeView>("overview");
  /** An event was chosen elsewhere, so the list shows also when the user has closed it before. */
  const [isListed, setListed] = createSignal(false);
  /** The events with their details open. They stay open, because one that closes would move the rest. */
  const [opened, setOpened] = createSignal<ReadonlySet<number>>(new Set());
  /** A phone has room for a taller one, for example for a chat. */
  const [isTall, setTall] = createSignal(false);
  let root!: HTMLElement;
  let overview!: HTMLDivElement;
  let chat!: HTMLDivElement;
  /** Everything above the events. */
  let above: HTMLDivElement | undefined;
  let chatButton: HTMLButtonElement | undefined;
  /** The event that was just clicked in the list, which is therefore in sight. */
  let clicked: number | undefined;
  /** Whether the last selection was about something else than the one before. */
  let isOther = false;

  const latestNode = (id: string | undefined) =>
    id === undefined ? undefined : props.timeline.latest?.nodes[id];
  const truthOf = (id: string | undefined) => (id === undefined ? undefined : props.data.truth()?.nodes[id]);
  const open = (seq: number, isOpen = true) => setOpened((before) => toggleSet(before, seq, isOpen));
  createEffect(
    on([() => props.selection, () => props.view], ([next, view]) => {
      if (!next) return;
      const before = shown();
      const isSameSelection = next.node === before.node && next.seq === before.seq;
      batch(() => {
        setShownView(view);
        // A new object for the same choice is no new choice.
        if (isSameSelection && before.node !== undefined) return;
        isOther = next.node !== before.node || next.node === undefined;
        setShown(next);
        if (isOther) {
          setOpened(new Set<number>());
          if (above) above.style.minHeight = "";
        }
        setListed(next.seq !== undefined);
        if (next.seq !== undefined) open(next.seq);
      });
    }),
  );
  // An effect of its own, because the page shows the new selection only after the one above.
  createEffect(
    on(shown, ({ seq }) => {
      if (isOther) overview.scrollTop = 0;
      if (seq !== undefined && seq !== clicked) reveal(seq);
    }),
  );
  const rowOf = (seq: number) => overview.querySelector(`[data-event="${seq}"]`);
  /** Only scrolls the panel. The scrollIntoView of the browser would also move what is around it. */
  const reveal = (seq: number) => {
    const row = rowOf(seq);
    if (!row) return;
    overview.scrollTop += scrollToReveal(row.getBoundingClientRect(), overview.getBoundingClientRect());
  };
  const pick = (event: EpicEvent) => {
    // The second click on an event closes it again.
    if (event.seq === current() && opened().has(event.seq)) return open(event.seq, false);
    const top = () => rowOf(event.seq)?.getBoundingClientRect().top ?? 0;
    const before = top();
    // What is above shows another moment after this, and must not move the list below the pointer.
    if (above) above.style.minHeight = `${above.offsetHeight}px`;
    open(event.seq);
    clicked = event.seq;
    props.onPickEvent(event);
    clicked = undefined;
    overview.scrollTop += top() - before;
  };

  const isReplay = () => props.seq < props.timeline.lastSeq;
  const nodeId = () => shown().node;
  const state = createMemo(() => props.timeline.stateAt(props.seq));
  /** As the log has it, and as it is really doing. They only differ while live. */
  const logged = (): EpicNode | undefined => (nodeId() === undefined ? undefined : state()?.nodes[nodeId() as string]);
  const truth = () => (isReplay() ? undefined : truthOf(nodeId()));
  const node = createMemo(() => {
    const found = logged();
    return found && observedNode(found, truth());
  });
  /** As it was last known, so the title stays the same at every moment, also before the node existed. */
  const known = () => (nodeId() === undefined ? undefined : props.timeline.nodes[nodeId() as string]);
  const wasRemoved = () => {
    const id = nodeId();
    return (
      id !== undefined &&
      props.timeline.events.some(({ seq, patch }) => seq <= props.seq && Object.hasOwn(Object(patch.nodes), id))
    );
  };
  const event = createMemo(() => (shown().seq === undefined ? undefined : props.timeline.eventAt(shown().seq as number)));
  const hazards = () => props.hazards.filter((hazard) => hazard.node === nodeId());
  const openHazards = () => hazards().filter(({ status }) => status === "open").length;
  const events = createMemo(() =>
    nodeId() === undefined ? [] : props.timeline.events.filter((e) => e.node === nodeId()).map((e) => e.seq),
  );
  const current = () => shown().seq ?? props.seq;
  const firstLater = createMemo(() => firstAfter(events(), props.seq));

  const nameOf = (id: string) => shortName(props.timeline.nodes, id);
  const wait = () => props.data.waits().find((each) => each.node === nodeId());
  const message = () => props.data.waitMessages().find((each) => each.node === nodeId());
  const now = createMemo(() => {
    const [id, found] = [nodeId(), node()];
    if (id === undefined || !found) return undefined;
    const last = events().findLast((seq) => seq <= props.seq);
    return nowInWords({
      node: found,
      event: last === undefined ? undefined : props.timeline.eventAt(last),
      truth: truth(),
      wait: isReplay() ? undefined : wait(),
      blocker: isReplay() ? undefined : props.data.health()?.blockers.find((each) => each.node === id),
      after: startsAfter(id, state()?.nodes ?? {}, state()?.edges ?? {}, nameOf),
      now: props.now,
      nameOf,
    });
  });
  const difference = () => logged() && differenceInWords(logged()!.status, truth());

  const canChat = () => {
    const found = latestNode(nodeId());
    return found !== undefined && (canHaveAgent(found) || truthOf(nodeId())?.thread != null);
  };
  const isChat = createMemo(() => shownView() === "chat" && canChat());
  // `shown` follows the selection one effect later. Without the comparison, an inspector that opens again
  // would ask for the sessions of the node before.
  const isChatActive = () => isChat() && props.view === "chat" && props.selection?.node === nodeId();
  /** The node whose chat has shown. It stays while the overview shows, with its place in the log. */
  const chatNode = createMemo<string | undefined>((before) => {
    const id = nodeId();
    if (!canChat()) return undefined;
    return isChatActive() || before === id ? id : undefined;
  });
  createEffect(
    on(
      isChat,
      (toChat) => {
        // The focus must not stay in the view that is gone. In a chat, its field takes it from here.
        const isInside = (toChat ? overview : chat).contains(document.activeElement);
        if (!isInside) return;
        if (toChat) root.focus({ preventScroll: true });
        else (chatButton?.isConnected ? chatButton : root).focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );

  const store = browserStore();
  const [widths, setWidths] = createSignal<Widths>(loadWidths(store));
  /** The width of the page that the panel is on. */
  const [space, setSpace] = createSignal(0);
  const shape = (): NodeView => (isChat() ? "chat" : "overview");
  const width = () => fitWidth(widths()[shape()], shape(), space());
  onMount(() => {
    const page = root.offsetParent ?? document.body;
    const measure = () => setSpace(page.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(page);
    onCleanup(() => observer.disconnect());
  });

  // Only for the floating button of the chat, which is outside of the page. Goes away with it, see #217.
  createEffect(() => document.documentElement.style.setProperty("--node-panel", `${width()}px`));
  onCleanup(() => document.documentElement.style.removeProperty("--node-panel"));

  createEffect(() => {
    if (!props.selection) setTall(false);
  });
  onMount(() =>
    onCleanup(
      attachSheetDrag(root, {
        isSheet: isPhone,
        isTall,
        onMove: (move) => {
          if (move === "close") props.onClose();
          else if (move !== "stay") setTall(move === "taller");
        },
      }),
    ),
  );
  const isEventsOpen = () => isListed() || isFoldOpen("events");

  return (
    <aside
      ref={(element) => {
        root = element;
        props.ref?.(element);
      }}
      class="inspector slide-panel z-20 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
      data-open={props.selection ? "" : undefined}
      data-about={nodeId()}
      data-view={shape()}
      data-tall={isTall() ? "" : undefined}
      style={{ "--node-width": `${width()}px` }}
      inert={!props.selection}
      aria-labelledby={titleId}
      tabindex="-1"
    >
      <div class="node-view" data-shown={isChat() ? undefined : ""} inert={isChat()}>
        <header class="node-header" data-sheet-handle>
          <div class="min-w-0 flex-1">
            <p class="flex h-6 items-center gap-2 text-xs text-muted-foreground" data-testid="chips">
              <Show when={node()}>{(found) => <StatusBadge status={found().status} />}</Show>
              <span class="min-w-0 truncate">
                <Show when={known()} fallback="Event of the epic">
                  {(found) => (
                    <>
                      {issueNumber(nodeId()!, found()) ?? TYPE_LOOKS[found().type].label}
                      <Show when={(node() ?? found()).wave !== undefined}> · Wave {(node() ?? found()).wave}</Show>
                    </>
                  )}
                </Show>
              </span>
            </p>
            <h2
              id={titleId}
              class="inspector-title mt-1 text-base leading-snug font-semibold [overflow-wrap:anywhere]"
              title={known()?.label ?? event()?.summary}
            >
              {known()?.label ?? event()?.summary ?? "Nothing selected"}
            </h2>
          </div>
          <IconButton label="Close the panel" variant="ghost" size="sm" class="-mt-1 -mr-1 max-md:size-11" onClick={props.onClose}>
            <X class="size-4" />
          </IconButton>
        </header>
        <div ref={overview} class="node-body pelen-scrollbar" data-panel="overview">
          <Show
            when={nodeId() !== undefined}
            fallback={
              <Show when={event()}>
                {(entry) => (
                  <PanelGroup title={`Event ${entry().seq}`}>
                    <p class="mb-3 text-sm font-medium">{entry().summary}</p>
                    <EventFacts event={entry()} />
                  </PanelGroup>
                )}
              </Show>
            }
          >
            <div ref={above} class="node-above">
              <Show
                when={node()}
                fallback={
                  <p class="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                    {wasRemoved() ? "This node was removed before this moment." : "This node did not exist yet at this moment."}
                  </p>
                }
              >
                <Show when={now()}>{(now) => <NowLine now={now()} difference={difference()} />}</Show>
              </Show>
              <Show when={canChat()}>
                <ChatButton
                  ref={(element) => (chatButton = element)}
                  thread={truthOf(nodeId())?.thread ?? null}
                  hasSuggestion={(wait()?.offer?.targets.length ?? 0) > 0}
                  onOpen={() => props.onView("chat")}
                />
              </Show>
              <Show when={node()}>
                {(found) => (
                  <>
                    <KeyFacts node={found()} message={isReplay() ? undefined : message()} now={props.now} />
                    <div class="node-folds">
                      <Fold name="details" title="Details" open={isFoldOpen("details")} onToggle={(open) => setFold("details", open)}>
                        <NodeDetails
                          id={nodeId()!}
                          node={found()}
                          title={known()?.label}
                          threadUrl={truth()?.thread?.url ?? found().thread?.url}
                        />
                      </Fold>
                      <Show when={hazards().length > 0}>
                        <Fold
                          name="hazards"
                          title="Hazards"
                          count={hazards().length}
                          open={isFoldOpen("hazards")}
                          onToggle={(open) => setFold("hazards", open)}
                          aside={
                            <Show when={openHazards() > 0}>
                              <span class="text-xs font-semibold text-destructive">{openHazards()} open</span>
                            </Show>
                          }
                        >
                          <HazardList hazards={hazards()} />
                        </Fold>
                      </Show>
                    </div>
                  </>
                )}
              </Show>
            </div>
            <Show when={events().length > 0}>
              <Fold
                name="events"
                title="Events"
                count={events().length}
                open={isEventsOpen()}
                onToggle={(open) => {
                  if (above) above.style.minHeight = "";
                  setListed(false);
                  setFold("events", open);
                }}
              >
                <ol class="event-list" aria-label="Events">
                  {/* By number, so an entry keeps the focus when all events are loaded again. */}
                  <For each={events()}>
                    {(seq) => (
                      <Show when={props.timeline.eventAt(seq)}>
                        {(entry) => (
                          <TimelineEntry
                            event={entry()}
                            open={opened().has(seq)}
                            current={seq === current()}
                            later={seq > props.seq}
                            replayPoint={seq === firstLater() ? props.seq : undefined}
                            onPick={() => pick(entry())}
                            onToggle={() => open(seq, !opened().has(seq))}
                          />
                        )}
                      </Show>
                    )}
                  </For>
                </ol>
              </Fold>
            </Show>
          </Show>
        </div>
      </div>

      <div ref={chat} class="node-view" data-panel="chat" data-shown={isChat() ? "" : undefined} inert={!isChat()}>
        <Show when={chatNode()} keyed>
          {(id) => (
            <NodeChat
              epicId={props.epicId}
              nodeId={id}
              name={nameOf(id) ?? "the overview"}
              timeline={props.timeline}
              hazards={props.latestHazards}
              thread={truthOf(id)?.thread ?? null}
              wait={props.data.waits().find((each) => each.node === id)}
              isActive={isChatActive()}
              isReplay={isReplay()}
              onReload={props.data.refetch}
              onBack={() => props.onView("overview")}
              onClose={props.onClose}
            />
          )}
        </Show>
      </div>

      <ResizeHandle
        label="Resize the panel"
        width={width()}
        widest={widestIn(space())}
        onResize={(wanted) =>
          // What the page cannot give now is not what the user wants later.
          setWidths((before) => ({ ...before, [shape()]: wanted && fitWidth(wanted, shape(), space()) }))
        }
        onDone={() => saveWidths(store, widths())}
      />
    </aside>
  );
}
