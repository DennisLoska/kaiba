import { cn } from "@pelen/kit/ui";
import ChevronDown from "lucide-solid/icons/chevron-down";
import { createUniqueId, For, type ParentProps, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { EpicEvent, Json } from "../../shared/contracts.ts";
import { Moment } from "../ui.tsx";
import { Fact } from "./facts.tsx";
import { SEVERITY_LOOKS } from "./looks.tsx";

export const SeverityLabel = (props: { severity: EpicEvent["severity"]; class?: string }) => {
  const look = () => SEVERITY_LOOKS[props.severity];
  return (
    <span class={cn("inline-flex items-center gap-1", look().text, props.class)}>
      <Dynamic component={look().icon} class="size-3.5" aria-hidden="true" />
      {look().label}
    </span>
  );
};

export function EventFacts(props: { event: EpicEvent }) {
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

/**
 * An event in the list. Nothing but its own details changes its height, so the list stands still while
 * the replay moves through it.
 */
export function TimelineEntry(props: {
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
