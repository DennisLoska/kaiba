import { cn, IconButton, Tabs, TabsContent, TabsList, TabsTrigger } from "@pelen/kit/ui";
import ChevronDown from "lucide-solid/icons/chevron-down";
import CircleCheck from "lucide-solid/icons/circle-check";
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
  type ParentProps,
  Show,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicEvent, EpicNode, Hazard, Json } from "../../shared/contracts.ts";
import { shortName } from "../lib/nodes.ts";
import { toggleSet } from "../lib/util.ts";
import type { EpicData } from "../replay/epic-data.ts";
import type { Timeline } from "../replay/timeline.ts";
import { formatDuration } from "../sequence/model.ts";
import { CI_LOOKS } from "../summary/looks.ts";
import { Moment, PanelGroup } from "../ui.tsx";
import { firstAfter, scrollToReveal } from "./events.ts";
import { ExternalLink } from "./ExternalLink.tsx";
import { onFocusRemoved } from "./focus.ts";
import { Chip, Fact } from "./facts.tsx";
import "./inspector.css";
import { type Icon, SEVERITY_LOOKS, StatusBadge, TYPE_LOOKS } from "./looks.tsx";
import { canHaveAgent } from "./session-model.ts";
import { SessionPanel } from "./SessionPanel.tsx";
import { WaitStrip } from "./WaitStrip.tsx";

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
  timeline: Timeline;
  /** The moment that the page shows. */
  seq: number;
  /** The hazards at that moment. */
  hazards: readonly Hazard[];
  /** The hazards now, whatever moment the page shows. */
  latestHazards: readonly Hazard[];
  /** For the waits, which are also those of now. */
  data: Pick<EpicData, "waits" | "waitMessages" | "truth" | "refetch">;
  /** The time of the server. */
  now: number;
  onClose: () => void;
  onPickEvent: (event: EpicEvent) => void;
  ref?: (element: HTMLElement) => void;
}

type Tab = "session" | "overview" | "events";
const PANEL =
  "pelen-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain p-4 [overflow-wrap:anywhere]";
/** The tabs keep their size and their place while another one shows. */
const TAB_PANEL = `${PANEL} absolute inset-0 mt-0 focus-visible:ring-inset focus-visible:ring-offset-0`;

/** Slides over the right side, or up from the bottom on a phone. The page behind stays usable. */
export function Inspector(props: InspectorProps) {
  const titleId = createUniqueId();
  // What was open stays visible while the drawer closes.
  const [shown, setShown] = createSignal<Selection>({});
  const [tab, setTab] = createSignal<Tab>("overview");
  /** The events with their details open. They stay open, because one that closes would move the rest. */
  const [opened, setOpened] = createSignal<ReadonlySet<number>>(new Set());
  let content: HTMLDivElement | undefined;
  /** The event that was just clicked in the list, which is therefore in sight. */
  let clicked: number | undefined;
  /** Whether the last selection was about something else than the one before. */
  let isOther = false;

  const latestNode = (id: string | undefined) =>
    id === undefined ? undefined : props.timeline.latest?.nodes[id];
  const open = (seq: number, isOpen = true) => setOpened((before) => toggleSet(before, seq, isOpen));
  createEffect(
    on(
      () => props.selection,
      (next, before) => {
        if (!next) return;
        const { node, seq } = next;
        isOther = !before || node !== before.node || node === undefined;
        batch(() => {
          setShown(next);
          if (isOther) setOpened(new Set<number>());
          if (seq !== undefined) setTab("events");
          else if (isOther) setTab(canHaveAgent(latestNode(node)) ? "session" : "overview");
          if (seq !== undefined) open(seq);
        });
      },
    ),
  );
  // An effect of its own, because the page shows the new selection only after the one above.
  createEffect(
    on(shown, ({ seq }) => {
      if (isOther) {
        for (const panel of content?.querySelectorAll("[data-panel]") ?? []) panel.scrollTop = 0;
      }
      if (seq !== undefined && seq !== clicked) reveal(seq);
    }),
  );
  /** Only scrolls the list. The scrollIntoView of the browser would also move what is around it. */
  const reveal = (seq: number) => {
    const row = content?.querySelector(`[data-event="${seq}"]`);
    const list = row?.closest("[data-panel]");
    if (!row || !list) return;
    list.scrollTop += scrollToReveal(row.getBoundingClientRect(), list.getBoundingClientRect());
  };
  const pick = (event: EpicEvent) => {
    // The second click on an event closes it again.
    if (event.seq === current() && opened().has(event.seq)) return open(event.seq, false);
    open(event.seq);
    clicked = event.seq;
    props.onPickEvent(event);
    clicked = undefined;
  };

  const isReplay = () => props.seq < props.timeline.lastSeq;
  let strip!: HTMLDivElement;
  onMount(() =>
    onFocusRemoved(strip, () =>
      strip.closest<HTMLElement>(".inspector")?.focus({ preventScroll: true }),
    ),
  );

  const nodeId = () => shown().node;
  const node = createMemo(() => {
    const id = nodeId();
    return id === undefined ? undefined : props.timeline.stateAt(props.seq)?.nodes[id];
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
  const events = createMemo(() =>
    nodeId() === undefined ? [] : props.timeline.events.filter((e) => e.node === nodeId()).map((e) => e.seq),
  );
  const current = () => shown().seq ?? props.seq;
  const firstLater = createMemo(() => firstAfter(events(), props.seq));
  // `shown` follows the selection one effect later. Without the comparison, an inspector that opens again
  // would ask for the sessions of the node before.
  const isSessionActive = () =>
    nodeId() !== undefined && props.selection?.node === nodeId() && tab() === "session";
  /** The node whose session has shown. It stays mounted while another tab shows. */
  const sessionNode = createMemo<string | undefined>((before) => {
    const id = nodeId();
    if (!latestNode(id)) return undefined;
    return isSessionActive() || before === id ? id : undefined;
  });
  const type = () => (known() ? TYPE_LOOKS[known()!.type] : undefined);

  return (
    <aside
      ref={(element) => props.ref?.(element)}
      class="inspector slide-panel z-20 flex flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
      data-open={props.selection ? "" : undefined}
      data-tab={nodeId() === undefined ? undefined : tab()}
      inert={!props.selection}
      aria-labelledby={titleId}
      tabindex="-1"
    >
      <header class="flex items-start gap-3 border-b border-border p-4 pr-3 max-md:py-2">
        <Show when={type()}>
          {(look) => (
            <span class="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground max-md:hidden">
              <Dynamic component={look().icon} class="size-4.5" aria-hidden="true" />
            </span>
          )}
        </Show>
        <div class="min-w-0 flex-1 space-y-1.5 max-md:space-y-0.5">
          <p class="truncate font-mono text-[11px] leading-4 text-muted-foreground">
            {nodeId() ?? "Event of the epic"}
          </p>
          <h2
            id={titleId}
            class="inspector-title text-base leading-snug font-semibold [overflow-wrap:anywhere]"
            title={known()?.label ?? event()?.summary}
          >
            {known()?.label ?? event()?.summary ?? "Nothing selected"}
          </h2>
          <div
            class="flex flex-wrap items-center gap-1.5 max-md:flex-nowrap max-md:overflow-hidden"
            data-testid="chips"
          >
            <Show when={node()}>{(current) => <StatusBadge status={current().status} />}</Show>
            <Show when={type()}>{(look) => <Chip>{look().label}</Chip>}</Show>
            <Show when={(node() ?? known())?.wave !== undefined}>
              <Chip>Wave {(node() ?? known())?.wave}</Chip>
            </Show>
          </div>
        </div>
        <IconButton label="Close the inspector" variant="ghost" size="sm" onClick={props.onClose}>
          <X class="size-4" />
        </IconButton>
      </header>

      {/* Outlives what it holds, to notice that a button with the focus went away. */}
      <div ref={strip} class="wait-strip pelen-scrollbar">
        <Show when={isReplay() ? undefined : nodeId()} keyed>
          {(id) => (
            <WaitStrip
              epicId={props.epicId}
              nodeId={id}
              wait={props.data.waits().find(({ node }) => node === id)}
              message={props.data.waitMessages().find(({ node }) => node === id)}
              now={props.now}
              nameOf={(node) => shortName(props.timeline.nodes, node)}
              onReload={props.data.refetch}
            />
          )}
        </Show>
      </div>

      <div ref={content} class="flex min-h-0 flex-1 flex-col">
        <Show
          when={nodeId() !== undefined}
          fallback={
            <div class={PANEL} data-panel="event">
              <Show when={event()}>
                {(entry) => (
                  <PanelGroup title={`Event ${entry().seq}`}>
                    <p class="mb-3 text-sm font-medium">{entry().summary}</p>
                    <EventFacts event={entry()} />
                  </PanelGroup>
                )}
              </Show>
            </div>
          }
        >
          <Tabs
            value={tab()}
            onChange={(value) => setTab(value as Tab)}
            class="min-h-0 flex-1 gap-0"
          >
            <div class="border-b border-border px-4 py-2 max-md:py-1">
              <TabsList class="grid w-full grid-cols-3 max-md:p-0.5" aria-label="About this node">
                <TabsTrigger value="session" class="sm:text-xs">Session</TabsTrigger>
                <TabsTrigger value="overview" class="sm:text-xs">Overview</TabsTrigger>
                <TabsTrigger value="events" class="sm:text-xs">Events ({events().length})</TabsTrigger>
              </TabsList>
            </div>
            <div class="inspector-tabs relative min-h-0 flex-1">
              <TabsContent
                value="overview"
                forceMount
                hidden={false}
                // Fixed, because Kobalte only looks for links again when the content changes.
                tabIndex={0}
                data-panel="overview"
                class={cn(TAB_PANEL, "space-y-5", tab() !== "overview" && "invisible")}
              >
                <p class="inspector-full-title text-sm font-semibold">{known()?.label}</p>
                <Show
                  when={node()}
                  fallback={
                    <p class="rounded-lg border border-dashed border-border p-3 text-sm text-muted-foreground">
                      {wasRemoved()
                        ? "This node was removed before this moment."
                        : "This node did not exist yet at this moment."}
                    </p>
                  }
                >
                  {(now) => <NodeDetails node={now()} title={known()?.label} hazards={hazards()} />}
                </Show>
              </TabsContent>
              <TabsContent
                value="events"
                forceMount
                hidden={false}
                // Its buttons take the focus.
                tabIndex={events().length > 0 ? -1 : 0}
                data-panel="events"
                class={cn(TAB_PANEL, tab() !== "events" && "invisible")}
              >
                <Show
                  when={events().length > 0}
                  fallback={
                    <p class="text-sm text-muted-foreground">No event is about this node.</p>
                  }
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
                </Show>
              </TabsContent>
              {/* The last one, so the Tab key goes from the tabs straight to the events. */}
              <TabsContent
                value="session"
                forceMount
                hidden={false}
                tabIndex={sessionNode() === undefined ? 0 : -1}
                data-panel="session"
                class={cn(
                  "absolute inset-0 mt-0 flex flex-col overflow-hidden",
                  tab() !== "session" && "invisible",
                )}
              >
                <Show
                  when={sessionNode()}
                  keyed
                  fallback={
                    <Show when={!latestNode(nodeId())}>
                      <p class="p-4 text-sm text-muted-foreground">
                        This node no longer exists in the epic.
                      </p>
                    </Show>
                  }
                >
                  {(id) => (
                    <SessionPanel
                      epicId={props.epicId}
                      nodeId={id}
                      timeline={props.timeline}
                      hazards={props.latestHazards}
                      thread={props.data.truth()?.nodes[id]?.thread ?? null}
                      isActive={isSessionActive()}
                      isReplay={isReplay()}
                    />
                  )}
                </Show>
              </TabsContent>
            </div>
          </Tabs>
        </Show>
      </div>
    </aside>
  );
}

function NodeDetails(props: {
  node: EpicNode;
  /** The title above, which is the last one the node had. */
  title: string | undefined;
  hazards: readonly Hazard[];
}) {
  const took = () => {
    const { started_at: start, ended_at: end } = props.node;
    const ms = start && end ? Date.parse(end) - Date.parse(start) : Number.NaN;
    return ms >= 0 ? formatDuration(ms) : undefined;
  };
  return (
    <>
      <Show when={props.node.activity}>
        <PanelGroup title="Activity">
          <p class="text-sm">{props.node.activity}</p>
        </PanelGroup>
      </Show>

      <PanelGroup title="Work">
        <dl class="facts">
          <Fact
            name="Title then"
            value={props.node.label === props.title ? undefined : props.node.label}
          />
          <Fact name="Role" value={props.node.role} />
          <Fact name="Model" value={props.node.model} kind="mono" />
          <Fact name="Repo" value={props.node.repo} kind="mono" />
          <Fact name="Started" value={props.node.started_at} kind="time" />
          <Fact name="Ended" value={props.node.ended_at} kind="time" />
          <Fact name="Duration" value={took()} />
          <Fact name="Link" value={props.node.url}>
            {(url) => (
              <ExternalLink href={url} wrap>
                {url.replace(/^https:\/\//, "")}
              </ExternalLink>
            )}
          </Fact>
          <Fact name="Thread" value={props.node.thread?.url}>
            {(url) => (
              <span class="flex min-w-0 flex-wrap items-center gap-x-2">
                <ExternalLink href={url}>Open thread</ExternalLink>
                <span class="text-muted-foreground">{props.node.thread?.status}</span>
              </span>
            )}
          </Fact>
        </dl>
        <Show when={props.node.owned_paths?.length}>
          <div class="mt-3">
            <p class="mb-1.5 text-xs text-muted-foreground">Owned paths</p>
            <ul class="flex flex-wrap gap-1">
              <For each={props.node.owned_paths}>
                {(path) => (
                  <li class="max-w-full rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-[11px] break-all">
                    {path}
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Show>
      </PanelGroup>

      <Show when={props.node.pr}>
        {(pr) => (
          <PanelGroup title="Pull request">
            <dl class="facts">
              <Fact name="PR" value={pr().url}>
                {(url) => (
                  <span class="flex items-center gap-2">
                    <ExternalLink href={url}>PR #{pr().number}</ExternalLink>
                    <Chip>{pr().state}</Chip>
                  </span>
                )}
              </Fact>
              <Fact name="HEAD" value={pr().head_sha} kind="sha" />
              <Fact name="Merge" value={pr().merge_sha} kind="sha" />
            </dl>
          </PanelGroup>
        )}
      </Show>

      <Show when={props.node.council}>
        {(council) => (
          <PanelGroup title="Council">
            <dl class="facts">
              <Fact name="Round" value={council().round}>
                {(round) =>
                  council().cap === undefined ? `${round}` : `${round} of ${council().cap}`
                }
              </Fact>
              <Fact name="Verdict" value={council().verdict ?? "None yet"}>
                {(verdict) => <Verdict value={verdict} />}
              </Fact>
              <Fact name="HEAD" value={council().head_sha} kind="sha" />
            </dl>
            <Show when={council().seats?.length}>
              <ul class="mt-3 divide-y divide-border rounded-lg border border-border">
                <For each={council().seats}>
                  {(seat) => (
                    <li class="flex items-center gap-2 px-2.5 py-2 text-xs">
                      <span class="min-w-0 flex-1">
                        <span class="block truncate font-medium">{seat.seat}</span>
                        <span class="block truncate font-mono text-[11px] text-muted-foreground">
                          {seat.model}
                        </span>
                      </span>
                      <Verdict value={seat.vote ?? "No vote"} />
                    </li>
                  )}
                </For>
              </ul>
            </Show>
          </PanelGroup>
        )}
      </Show>

      <Show when={props.node.ci}>
        {(ci) => (
          <PanelGroup title="CI">
            <dl class="facts">
              <Fact name="Checks" value={ci().state}>
                {(state) => (
                  <Verdict
                    value={CI_LOOKS[state].detail ?? CI_LOOKS[state].label}
                    text={CI_LOOKS[state].text}
                    icon={state === "passed" || state === "failed" ? CI_LOOKS[state].icon : undefined}
                  />
                )}
              </Fact>
              <Fact name="Run" value={ci().url}>
                {(url) => <ExternalLink href={url}>Open the run</ExternalLink>}
              </Fact>
              <Fact name="HEAD" value={ci().head_sha} kind="sha" />
            </dl>
          </PanelGroup>
        )}
      </Show>

      <Show when={props.hazards.length > 0}>
        <PanelGroup title="Hazards" count={props.hazards.length}>
          <ul class="space-y-2">
            <For each={props.hazards}>{(hazard) => <HazardCard hazard={hazard} />}</For>
          </ul>
        </PanelGroup>
      </Show>
    </>
  );
}

const SeverityLabel = (props: { severity: EpicEvent["severity"]; class?: string }) => {
  const look = () => SEVERITY_LOOKS[props.severity];
  return (
    <span class={cn("inline-flex items-center gap-1", look().text, props.class)}>
      <Dynamic component={look().icon} class="size-3.5" aria-hidden="true" />
      {look().label}
    </span>
  );
};

function EventFacts(props: { event: EpicEvent }) {
  const data = () => Object.entries(props.event.data).filter(([, value]) => value !== null);
  return (
    <dl class="facts">
      <Fact name="Kind" value={props.event.kind} kind="mono" />
      <Fact name="Severity" value={props.event.severity}>
        {(severity) => <SeverityLabel severity={severity} />}
      </Fact>
      <Fact name="Time" value={props.event.ts} kind="time" />
      <Fact name="From" value={props.event.actor} kind="mono" />
      <Fact name="To" value={props.event.target} kind="mono" />
      <For each={data()}>
        {([key, value]) => <Fact name={key.replaceAll("_", " ")} value={toText(value)} kind="mono" />}
      </For>
    </dl>
  );
}

const toText = (value: Json) => (typeof value === "string" ? value : JSON.stringify(value));

function HazardCard(props: { hazard: Hazard }) {
  const isOpen = () => props.hazard.status === "open";
  return (
    <li
      class={cn(
        "rounded-lg border p-3 text-sm",
        isOpen() ? "border-destructive/50 bg-destructive/5" : "border-border bg-muted/40",
      )}
    >
      <div class="mb-1 flex items-center gap-2 text-xs">
        <SeverityLabel severity={props.hazard.severity} class="font-semibold" />
        <span class="min-w-0 truncate text-muted-foreground">{props.hazard.category}</span>
        <span
          class={cn(
            "ml-auto inline-flex shrink-0 items-center gap-1 font-semibold",
            isOpen() ? "text-destructive" : "text-success",
          )}
        >
          <Show when={!isOpen()}>
            <CircleCheck class="size-3.5" aria-hidden="true" />
          </Show>
          {isOpen() ? "Open" : "Resolved"}
        </span>
      </div>
      <p>{props.hazard.summary}</p>
      <Show when={props.hazard.mitigation}>
        <p class="mt-1 text-muted-foreground">{props.hazard.mitigation}</p>
      </Show>
    </li>
  );
}

/**
 * An event in the list. Nothing but its own details changes its height, so the list stands still while
 * the replay moves through it.
 */
function TimelineEntry(props: {
  event: EpicEvent;
  open: boolean;
  /** The page shows the moment of this event. */
  current: boolean;
  /** It happens after the moment that the page shows. */
  later: boolean;
  /** Set on the first later event: the moment that the page shows. */
  replayPoint: number | undefined;
  onPick: () => void;
  /** Opens or closes the details, and leaves the replay where it is. */
  onToggle: () => void;
}) {
  const detailsId = createUniqueId();
  const look = () => SEVERITY_LOOKS[props.event.severity];
  return (
    <li
      data-event={props.event.seq}
      class={cn(
        "relative rounded-lg border",
        props.current ? "border-primary ring-1 ring-primary" : "border-transparent",
        props.open && !props.current && "border-border",
      )}
    >
      <Show when={props.replayPoint !== undefined}>
        <p class="replay-divider text-[10px] leading-3.5 font-semibold text-muted-foreground">
          <span class="bg-popover px-2">After replay point · seq {props.replayPoint}</span>
        </p>
      </Show>
      <div
        class={cn(
          "flex items-stretch rounded-[inherit] text-xs leading-4 hover:bg-accent hover:text-accent-foreground",
          props.open && "rounded-b-none",
          props.current && "bg-accent text-accent-foreground",
        )}
      >
        <button
          type="button"
          onClick={() => props.onPick()}
          aria-current={props.current ? "step" : undefined}
          class="press flex min-w-0 flex-1 items-start gap-2 rounded-[inherit] py-1 pl-2 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
        >
          <Dynamic
            component={look().icon}
            class={`mt-px size-3.5 shrink-0 ${look().text}`}
            aria-label={look().label}
          />
          <span class="min-w-0 flex-1">
            <span class="block">{props.event.summary}</span>
            <span class="flex h-4 items-center gap-1.5">
              <span class="min-w-0 truncate font-mono text-[11px] text-muted-foreground">
                {props.event.kind}
              </span>
              <Show
                when={props.current}
                fallback={
                  <Show when={props.later}>
                    <Tag class="bg-muted text-muted-foreground">Later</Tag>
                  </Show>
                }
              >
                <Tag class="bg-primary text-primary-foreground">
                  {props.open ? "Selected" : `At seq ${props.event.seq}`}
                </Tag>
              </Show>
            </span>
          </span>
          <Moment
            ts={props.event.ts}
            clockOnly
            class="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums"
          />
        </button>
        <button
          type="button"
          onClick={() => props.onToggle()}
          aria-label={`Details of event ${props.event.seq}`}
          aria-expanded={props.open}
          aria-controls={props.open ? detailsId : undefined}
          class="flex w-8 shrink-0 items-start justify-center rounded-[inherit] pt-1 text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:w-11"
        >
          <ChevronDown
            class={cn(
              "mt-px size-3.5 transition-transform motion-reduce:transition-none",
              props.open && "rotate-180",
            )}
            aria-hidden="true"
          />
        </button>
      </div>
      <Show when={props.open}>
        <div id={detailsId} class="border-t border-border p-3" data-testid="event-details">
          <h3 class="mb-2 text-xs font-semibold text-muted-foreground">Event {props.event.seq}</h3>
          <EventFacts event={props.event} />
        </div>
      </Show>
    </li>
  );
}

const Tag = (props: ParentProps<{ class: string }>) => (
  <span class={`shrink-0 rounded-full px-1.5 text-[10px] leading-4 font-semibold ${props.class}`}>
    {props.children}
  </span>
);

const VERDICT_LOOKS: Record<string, { text: string; icon?: Icon }> = {
  PASS: { text: "text-success", icon: CircleCheck },
  FAIL: { text: "text-destructive", icon: SEVERITY_LOOKS.error.icon },
};

function Verdict(props: { value: string; text?: string; icon?: Icon }) {
  const look = () => VERDICT_LOOKS[props.value];
  const icon = () => props.icon ?? look()?.icon;
  return (
    <span class={`inline-flex items-center gap-1 text-xs font-semibold ${props.text ?? look()?.text ?? "text-muted-foreground"}`}>
      <Show when={icon()}>
        {(Glyph) => <Dynamic component={Glyph()} class="size-3.5" aria-hidden="true" />}
      </Show>
      {props.value}
    </span>
  );
}
