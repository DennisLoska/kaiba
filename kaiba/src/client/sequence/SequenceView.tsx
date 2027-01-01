import { Button, cn, EmptyState, Select, Skeleton } from "@pelen/kit/ui";
import { createEffect, createMemo, createSignal, For, Index, Show, untrack } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Actor, EpicEvent, Hazard } from "../../shared/contracts.ts";
import { phaseLabel } from "../canvas/layout.ts";
import { ExternalLink } from "../inspector/ExternalLink.tsx";
import { formatDay } from "../inspector/format.ts";
import { createWorld } from "../canvas/use-world.ts";
import { createInspectorFocus, Inspector, type Selection } from "../inspector/Inspector.tsx";
import type { NodeView } from "../inspector/view.ts";
import { actorIcon, kindLook, ProvenanceBadge, SEVERITY_LOOKS } from "../inspector/looks.tsx";
import { createMediaQuery, createReducedMotion } from "../inspector/motion.ts";
import type { EpicData } from "../replay/epic-data.ts";
import type { Timeline } from "../replay/timeline.ts";
import { EpicLoader, Moment, SearchField } from "../ui.tsx";
import {
  actorsOf,
  type EventFilter,
  eventLinks,
  filterEvents,
  formatDuration,
  groupByPhase,
  layoutBars,
  NO_FILTER,
  pairEvents,
  type PhaseGroup,
  type Span,
} from "./model.ts";
import "./sequence.css";

/** Fixed heights, so the bars know where their events are without measuring 2,000 rows. */
const ROW = 76;
const BAND = 44;
/** The line of the arrow within its row. */
const ARROW = 60;

export default function SequenceView(props: { epicId: string }) {
  return (
    <EpicLoader
      epicId={props.epicId}
      loading={
        <Loading />
      }
    >
      {(timeline, hazards, data) => (
        <Sequence epicId={props.epicId} timeline={timeline()} hazards={hazards()} data={data} />
      )}
    </EpicLoader>
  );
}

/** The same bar, lanes and rows, so nothing moves when the events are there. */
function Loading() {
  return (
    <div
      class="sequence"
      style={{ "--lanes": 1, "--row": `${ROW}px`, "--band": `${BAND}px` }}
      aria-busy="true"
      aria-label="Loading the events"
    >
      <div class="sequence-bar border-b border-border px-4 py-3 md:px-6">
        <div class="min-w-0 flex-1 basis-64 space-y-1">
          <Skeleton class="h-5 w-64 max-w-full" />
          <Skeleton class="h-4 w-32" />
        </div>
        <div class="sequence-filters">
          <Skeleton class="sequence-search h-9 max-md:h-11" />
          <Skeleton class="h-9 max-md:h-11" />
          <Skeleton class="h-9 max-md:h-11" />
        </div>
      </div>
      <div class="sequence-lanes" />
      <div class="phase-band">
        <div class="phase-title">
          <Skeleton class="h-4 w-56" />
        </div>
      </div>
      <For each={[40, 24, 56, 32, 48, 28]}>
        {(at) => (
          <div class="step">
            <div class="step-time">
              <Skeleton class="h-3 w-12" />
            </div>
            <Skeleton class="mt-2 h-11 w-60 max-w-[60%] rounded-lg" style={{ "margin-left": `${at - 20}%` }} />
          </div>
        )}
      </For>
    </div>
  );
}

function Sequence(props: {
  epicId: string;
  timeline: Timeline;
  hazards: readonly Hazard[];
  data: EpicData;
}) {
  const world = createWorld();
  const reduced = createReducedMotion();
  const isPhone = createMediaQuery("(width < 48rem)");
  const [filter, setFilter] = createSignal<EventFilter>(NO_FILTER);
  const [selection, setSelection] = createSignal<Selection>();
  const [nodeView, setNodeView] = createSignal<NodeView>("overview");
  let root: HTMLDivElement | undefined;
  let scroller: HTMLDivElement | undefined;
  let inspector: HTMLElement | undefined;

  const epic = () => props.timeline.latest?.epic;
  const actors = createMemo(() => actorsOf(props.timeline.events));
  const laneOf = createMemo(() => new Map(actors().map((actor, index) => [actor, index])));
  const spans = createMemo(() => pairEvents(props.timeline.events));
  /** By both of its events, because each of them shows the duration. */
  const spanOf = createMemo(
    () =>
      new Map(
        spans().flatMap((span) => [
          [span.started.seq, span],
          [span.finished.seq, span],
        ]),
      ),
  );
  const shown = createMemo(() =>
    filterEvents(props.timeline.events, filter(), props.timeline.nodes),
  );
  const isFiltered = () => shown().length < props.timeline.events.length;
  const groups = createMemo(() => {
    const visible = new Set(shown());
    return groupByPhase(props.timeline.events).flatMap((group) => {
      const events = group.events.filter((event) => visible.has(event));
      return events.length > 0 ? [{ ...group, events, all: group.events }] : [];
    });
  });
  /** By the number of its first event. The rows below are keyed by numbers, so they outlive a load. */
  const groupOf = createMemo(
    () => new Map(groups().map((group) => [group.all[0]?.seq ?? 0, group])),
  );
  const tops = createMemo(() => {
    const result = new Map<number, number>();
    let top = 0;
    for (const { events } of groups()) {
      top += BAND;
      for (const { seq } of events) {
        result.set(seq, top);
        top += ROW;
      }
    }
    return result;
  });
  const bars = createMemo(() =>
    layoutBars(spans()).flatMap(({ span, depth }) => {
      const [from, to] = [tops().get(span.started.seq), tops().get(span.finished.seq)];
      const lane = laneOf().get(span.started.actor);
      if (from === undefined || to === undefined || lane === undefined) return [];
      return [{ span, depth, lane, top: from + ARROW, height: to - from }];
    }),
  );

  const change = (part: Partial<EventFilter>) => {
    setFilter((before) => ({ ...before, ...part }));
    scroller?.scrollTo({ top: 0 });
  };
  const buttonOf = (seq: number) =>
    scroller?.querySelector<HTMLElement>(`[data-seq="${seq}"] .step-button`);
  const scrollTo = (seq: number) => {
    const top = tops().get(seq);
    if (top === undefined || !scroller) return;
    // Below the band of its phase, with one row before it where there is room.
    const target = top - BAND - (isPhone() ? 0 : ROW);
    scroller.scrollTo({ top: target, behavior: reduced() ? "auto" : "smooth" });
  };
  const select = (event: EpicEvent, byKeyboard: boolean) => {
    setNodeView("overview");
    setSelection({ node: event.node, seq: event.seq });
    // The drawer covers the lower half of a phone, and with it maybe this row.
    if (isPhone()) scrollTo(event.seq);
    if (byKeyboard) drawer.focusInspector();
  };
  const close = () => {
    const seq = selection()?.seq;
    if (seq !== undefined) drawer.returnFocus(buttonOf(seq));
    // In this order, so the chat stays in sight while the panel leaves.
    setSelection(undefined);
    setNodeView("overview");
  };
  const goTo = (event: EpicEvent) => {
    // The event may be hidden, and then there is nothing to scroll to.
    if (!tops().has(event.seq)) setFilter(NO_FILTER);
    setSelection({ node: event.node, seq: event.seq });
    scrollTo(event.seq);
  };
  const drawer = createInspectorFocus({
    root: () => root,
    inspector: () => inspector,
    // A chat goes back to its node first.
    onEscape: () => (nodeView() === "chat" && selection() ? setNodeView("overview") : close()),
  });
  const onArrow = (event: KeyboardEvent) => {
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    const row = (event.target as HTMLElement).closest<HTMLElement>("[data-seq]");
    if (!by || !row) return;
    const index = shown().findIndex(({ seq }) => seq === Number(row.dataset.seq));
    const next = shown()[index + by];
    if (!next) return;
    event.preventDefault();
    const button = buttonOf(next.seq);
    button?.focus({ preventScroll: true });
    button?.closest("[data-seq]")?.scrollIntoView({ block: "nearest" });
  };
  // A filter for an actor that a re-ingest removed would hide everything without a visible reason.
  createEffect(() => {
    const { actor } = filter();
    if (actor !== "all" && !laneOf().has(actor)) change({ actor: "all" });
  });

  return (
    <div
      ref={root}
      class="sequence"
      style={{
        "--lanes": Math.max(actors().length, 1),
        "--row": `${ROW}px`,
        "--band": `${BAND}px`,
        "--arrow": `${ARROW}px`,
      }}
    >
      <div class="sequence-bar border-b border-border bg-background px-4 py-3 md:px-6">
        <div class="min-w-0 flex-1 basis-64">
          <div class="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
            <h1 class="min-w-0 truncate text-base font-semibold" title={epic()?.title}>
              {epic()?.title ?? props.epicId}
            </h1>
            <Show when={epic()}>
              {(info) => <ProvenanceBadge provenance={info().provenance} />}
            </Show>
          </div>
          <p
            class="text-xs text-muted-foreground tabular-nums"
            role={isFiltered() ? "status" : undefined}
          >
            {isFiltered()
              ? `${shown().length} of ${props.timeline.events.length} events`
              : `${props.timeline.events.length} events, ${actors().length} actors`}
          </p>
        </div>
        <div class="sequence-filters">
          <SearchField
            class="sequence-search min-w-0"
            label="Search events"
            placeholder="Search events"
            value={filter().text}
            onInput={(text) => change({ text })}
          />
          <Select
            aria-label="Severity"
            value={filter().severity}
            onChange={(severity) => change({ severity: severity as EventFilter["severity"] })}
            options={[
              { value: "all", label: "Any severity" },
              { value: "warn", label: "Warnings and worse" },
              { value: "error", label: "Errors and worse" },
            ]}
          />
          <Select
            aria-label="Actor"
            value={filter().actor}
            onChange={(actor) => change({ actor: actor as EventFilter["actor"] })}
            options={[
              { value: "all", label: "Every actor" },
              ...actors().map((actor) => ({ value: actor, label: actor })),
            ]}
          />
        </div>
      </div>

      <div
        ref={scroller}
        class="sequence-scroller pelen-scrollbar"
        data-testid="sequence"
        onKeyDown={onArrow}
      >
        <div class="sequence-lanes" role="list" aria-label="Actors">
          <div class="sequence-corner text-xs text-muted-foreground">Time</div>
          <For each={actors()}>{(actor) => <ActorHead actor={actor} />}</For>
        </div>

        <Show
          when={groups().length > 0}
          fallback={
            <div class="sticky left-0 w-screen max-w-full p-8">
              <EmptyState
                title={isFiltered() ? "No event matches" : "No events yet"}
                description={
                  isFiltered()
                    ? "Another filter or fewer words may find it."
                    : "The first one appears here by itself, as soon as an agent reports it."
                }
                action={
                  <Show when={isFiltered()}>
                    <Button variant="outline" onClick={() => setFilter(NO_FILTER)}>
                      Clear the filter
                    </Button>
                  </Show>
                }
              />
            </div>
          }
        >
          <div class="sequence-body">
            <div class="sequence-lines" aria-hidden="true">
              <For each={actors()}>
                {(_, index) => <span class="lifeline" style={{ "--at": index() }} />}
              </For>
              <For each={bars()}>
                {(bar) => (
                  <span
                    class="busy-bar"
                    style={{
                      "--at": bar.lane,
                      "--depth": bar.depth,
                      top: `${bar.top}px`,
                      height: `${bar.height}px`,
                    }}
                  />
                )}
              </For>
            </div>
            <For each={[...groupOf().keys()]}>
              {(first) => (
                <Show when={groupOf().get(first)}>
                  {(group) => (
                    <section aria-label={bandTitle(group())}>
                      <PhaseBand group={group()} total={group().all.length} />
                      <ol>
                        <For each={group().events.map(({ seq }) => seq)}>
                          {(seq) => (
                            <Show when={props.timeline.eventAt(seq)}>
                              {(event) => (
                                <EventRow
                                  event={event()}
                                  from={laneOf().get(event().actor) ?? 0}
                                  to={laneOf().get(event().target ?? event().actor)}
                                  span={spanOf().get(seq)}
                                  timeline={props.timeline}
                                  selected={selection()?.seq === seq}
                                  onSelect={(byKeyboard) => select(event(), byKeyboard)}
                                />
                              )}
                            </Show>
                          )}
                        </For>
                      </ol>
                    </section>
                  )}
                </Show>
              )}
            </For>
          </div>
        </Show>
      </div>

      <Inspector
        epicId={props.epicId}
        ref={(el) => { inspector = el; }}
        selection={selection()}
        view={nodeView()}
        onView={setNodeView}
        timeline={props.timeline}
        seq={props.timeline.lastSeq}
        hazards={props.hazards}
        latestHazards={props.hazards}
        data={props.data}
        now={world.now()}
        onClose={close}
        onPickEvent={goTo}
      />
    </div>
  );
}

const bandTitle = ({ phase, number }: PhaseGroup) =>
  number === undefined
    ? phaseLabel(phase || "Unknown phase")
    : `Phase ${number}: ${phaseLabel(phase)}`;

function PhaseBand(props: { group: PhaseGroup & { all: EpicEvent[] }; total: number }) {
  const first = () => props.group.all[0];
  const length = () => {
    const [start, end] = [first(), props.group.all.at(-1)];
    return start && end ? Date.parse(end.ts) - Date.parse(start.ts) : 0;
  };
  return (
    <div class="phase-band">
      <h2 class="phase-title">
        <span class="font-semibold">{bandTitle(props.group)}</span>
        <Show when={first()}>
          {(event) => (
            <span class="font-normal text-muted-foreground tabular-nums">
              {formatDay(event().ts)}
              <Show when={length() > 0}>, {formatDuration(length())}</Show>
              <span class="max-md:hidden">
                , {props.total} {props.total === 1 ? "event" : "events"}
              </span>
            </span>
          )}
        </Show>
      </h2>
    </div>
  );
}

function ActorHead(props: { actor: Actor }) {
  const child = () => (props.actor.startsWith("child:") ? props.actor.slice(6) : undefined);
  return (
    <div class="actor" role="listitem" title={props.actor}>
      <span class="grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-card text-muted-foreground">
        <Dynamic component={actorIcon(props.actor)} class="size-3.5" aria-hidden="true" />
      </span>
      <span class="w-full truncate text-center text-[11px] leading-4 font-semibold">
        <Show when={child()} fallback={props.actor}>
          <span class="font-normal text-muted-foreground">child:</span>
          {child()}
        </Show>
      </span>
    </div>
  );
}

function EventRow(props: {
  event: EpicEvent;
  from: number;
  to: number | undefined;
  span: Span | undefined;
  timeline: Timeline;
  selected: boolean;
  onSelect: (byKeyboard: boolean) => void;
}) {
  const look = () => SEVERITY_LOOKS[props.event.severity];
  /** What went wrong matters more than what kind of event it was. */
  const icon = () => (props.event.severity === "info" ? kindLook(props.event.kind) : look());
  const to = () => props.to ?? props.from;
  // The past of an event does not change without the event, so later events are no reason to look again.
  const links = createMemo(() => {
    const { event } = props;
    return untrack(() => eventLinks(event, props.timeline));
  });
  const route = () =>
    props.event.target ? `${props.event.actor} to ${props.event.target}` : props.event.actor;
  return (
    <li
      class="step"
      data-seq={props.event.seq}
      data-severity={props.event.severity}
      data-selected={props.selected ? "" : undefined}
    >
      <div class="step-time">
        <Moment ts={props.event.ts} clockOnly />
        <span class="text-[11px]">#{props.event.seq}</span>
      </div>

      <span class="step-gap" style={{ "--at": Math.min(props.from, to()) }} />
      <div class={cn("step-card press", props.selected && "is-selected")}>
        <button
          type="button"
          class="step-button"
          title={props.event.summary}
          aria-label={`${props.event.summary}, ${props.event.kind}, ${route()}`}
          aria-expanded={props.selected}
          onClick={(event) => props.onSelect(event.detail === 0)}
        />
        <Dynamic
          component={icon().icon}
          class={`size-4 shrink-0 ${icon().text}`}
          aria-label={look().label}
        />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-xs leading-4 font-semibold">{props.event.summary}</span>
          <span class="flex items-center gap-2 text-[11px] leading-4 text-muted-foreground">
            <span class="truncate font-mono">{props.event.kind}</span>
            <Show when={props.span}>
              {(span) => (
                <span
                  class="shrink-0 rounded-full bg-muted px-1.5 font-medium text-foreground tabular-nums"
                  title={`From event ${span().started.seq} to event ${span().finished.seq}`}
                >
                  {formatDuration(span().ms)}
                </span>
              )}
            </Show>
            {/* By place, so a link keeps the focus when the history is loaded again. */}
            <Index each={links()}>
              {(link) => (
                <ExternalLink href={link().href} class="relative z-10 shrink-0 font-medium">
                  {link().label}
                </ExternalLink>
              )}
            </Index>
          </span>
        </span>
      </div>

      <span
        class="arrow"
        data-to={to() === props.from ? "self" : to() > props.from ? "right" : "left"}
        style={{ "--at": Math.min(props.from, to()), "--reach": Math.abs(to() - props.from) }}
        aria-hidden="true"
      />
    </li>
  );
}
