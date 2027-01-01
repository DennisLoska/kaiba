import { cn, RangeInput } from "@pelen/kit/ui";
import Pause from "lucide-solid/icons/pause";
import Play from "lucide-solid/icons/play";
import Radio from "lucide-solid/icons/radio";
import StepBack from "lucide-solid/icons/step-back";
import StepForward from "lucide-solid/icons/step-forward";
import { createMemo, For, type JSX, Show } from "solid-js";
import { formatClock, formatDay } from "../inspector/format.ts";
import { PanelGroup } from "../ui.tsx";
import { type Replay, SPEEDS } from "./replay.ts";
import "./replay.css";
import type { Timeline } from "./timeline.ts";

/** Moves the whole page through the history of the epic. Made for the narrow column of a sidebar. */
export function ReplayControls(props: { replay: Replay; timeline: Timeline }) {
  const share = (seq: number) => seq / Math.max(props.replay.maxSeq(), 1);
  const troubles = createMemo(() =>
    props.timeline.events.filter(({ severity }) => severity !== "info"),
  );
  const caption = () => props.replay.event()?.summary ?? "Before the first event";

  return (
    <PanelGroup
      title="Replay"
      heading="h2"
      labeled
      headerClass="h-6"
      aside={
        <div class="flex items-center gap-2">
          <Show when={!props.replay.live()}>
            <JumpToLive replay={props.replay} />
          </Show>
          <ReplayBadge live={props.replay.live()} />
        </div>
      }
    >
      <p class="replay-caption" title={caption()} data-testid="caption">
        {caption()}
      </p>

      <div class="relative mt-1.5">
        {/* Where something went wrong, to aim at. */}
        <div
          class="pointer-events-none absolute inset-x-[0.5625rem] top-0 h-1.5"
          aria-hidden="true"
        >
          <For each={troubles()}>
            {({ seq, severity }) => (
              <span
                class={cn(
                  "absolute top-0 h-1.5 w-0.5 -translate-x-1/2 rounded-full",
                  severity === "warn" ? "bg-warning" : "bg-destructive",
                )}
                style={{ left: `${share(seq) * 100}%` }}
              />
            )}
          </For>
        </div>
        <RangeInput
          class="replay-range"
          aria-label="Position in the history"
          aria-valuetext={`Event ${props.replay.seq()} of ${props.replay.maxSeq()}: ${caption()}`}
          min={0}
          max={props.replay.maxSeq()}
          step={1}
          value={props.replay.seq()}
          style={{ "--share": share(props.replay.seq()) }}
          onInput={(event) => props.replay.seek(Number(event.currentTarget.value))}
        />
      </div>

      <div class="replay-moment flex items-baseline justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span class="min-w-0 truncate">
          <Show when={props.replay.event()}>
            {(event) => (
              <time dateTime={event().ts} title={event().ts}>
                {formatDay(event().ts)}, {formatClock(event().ts)}
              </time>
            )}
          </Show>
        </span>
        <span class="shrink-0 font-mono whitespace-nowrap" title="Event of all events">
          {positionOf(props.replay)}
        </span>
      </div>

      <div class="mt-1.5 flex items-center justify-between gap-2">
        <div class="flex shrink-0 items-center gap-0.5">
          <StepButton
            label="Step back"
            disabled={props.replay.seq() === 0}
            onClick={() => props.replay.step(-1)}
          >
            <StepBack class="size-4" aria-hidden="true" />
          </StepButton>
          <button
            type="button"
            aria-label={props.replay.playing() ? "Pause" : "Play"}
            disabled={props.replay.maxSeq() === 0}
            onClick={() => props.replay.toggle()}
            class="press grid size-10 place-items-center rounded-full bg-primary text-primary-foreground shadow-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover focus-visible:outline-none disabled:opacity-50 max-md:size-11"
          >
            <Show
              when={props.replay.playing()}
              fallback={<Play class="size-4 translate-x-px fill-current" aria-hidden="true" />}
            >
              <Pause class="size-4 fill-current" aria-hidden="true" />
            </Show>
          </button>
          <StepButton
            label="Step forward"
            disabled={props.replay.live()}
            onClick={() => props.replay.step(1)}
          >
            <StepForward class="size-4" aria-hidden="true" />
          </StepButton>
        </div>

        <div
          class="flex min-w-0 max-w-40 flex-1 items-center rounded-lg bg-muted p-0.5"
          role="group"
          aria-label="Speed"
        >
          <For each={SPEEDS}>
            {(speed) => (
              <button
                type="button"
                aria-pressed={props.replay.speed() === speed}
                onClick={() => props.replay.setSpeed(speed)}
                class="press h-7 min-w-0 flex-1 rounded-md text-[11px] font-medium tracking-tight whitespace-nowrap text-muted-foreground tabular-nums hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm max-md:h-10"
              >
                {speed}x
              </button>
            )}
          </For>
        </div>
      </div>
    </PanelGroup>
  );
}

/** For the title bar while the controls are out of sight, so nobody is stuck in the past. */
export function ReplayChip(props: { replay: Replay }) {
  return (
    <div class="replay-chip flex shrink-0 items-center gap-2" data-testid="replay-chip">
      <ReplayBadge live={false} position={positionOf(props.replay)} />
      <JumpToLive replay={props.replay} />
    </div>
  );
}

const positionOf = (replay: Replay) => `${replay.seq()}/${replay.maxSeq()}`;

function ReplayBadge(props: { live: boolean; position?: string }) {
  return (
    <span
      class={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] leading-4 font-bold whitespace-nowrap tabular-nums",
        props.live
          ? "border-success/50 bg-success/10 text-success"
          : "border-warning/50 bg-warning/10 text-warning",
      )}
    >
      <Show when={props.live} fallback={props.position ? `REPLAY ${props.position}` : "REPLAY"}>
        <Radio class="size-3" aria-hidden="true" />
        LIVE
      </Show>
    </span>
  );
}

function JumpToLive(props: { replay: Replay }) {
  return (
    <button
      type="button"
      onClick={() => props.replay.goLive()}
      class="press spring-in relative shrink-0 rounded-md bg-primary px-2.5 py-1 text-[11px] leading-4 font-semibold text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-popover focus-visible:outline-none max-md:after:absolute max-md:after:-inset-x-2 max-md:after:-inset-y-2.5"
    >
      Jump to live
    </button>
  );
}

function StepButton(props: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: JSX.Element;
}) {
  return (
    <button
      type="button"
      aria-label={props.label}
      title={props.label}
      disabled={props.disabled}
      onClick={() => props.onClick()}
      class="press grid size-9 place-items-center rounded-full text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-40 max-md:size-11"
    >
      {props.children}
    </button>
  );
}
