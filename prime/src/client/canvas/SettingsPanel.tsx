import { Button, cn, Switch } from "@pelen/kit/ui";
import Columns3 from "lucide-solid/icons/columns-3";
import LayoutGrid from "lucide-solid/icons/layout-grid";
import Maximize from "lucide-solid/icons/maximize";
import Minus from "lucide-solid/icons/minus";
import Plus from "lucide-solid/icons/plus";
import RotateCcw from "lucide-solid/icons/rotate-ccw";
import Rows3 from "lucide-solid/icons/rows-3";
import Workflow from "lucide-solid/icons/workflow";
import { For, type JSX, type ParentProps, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { NODE_STATUSES, type NodeStatus } from "../../shared/contracts.ts";
import { STATUS_LOOKS } from "../inspector/looks.tsx";
import type { LayoutMode, Orientation } from "./layout.ts";
import type { CanvasSettings } from "./storage.ts";

/** The wave of an issue. Every other node, and an issue without one, has none. */
export type WaveFilter = number | "none";

export interface SettingsPanelProps {
  open: boolean;
  settings: CanvasSettings;
  /** The one that shows, also when the user chose none. */
  orientation: Orientation;
  onChange: (change: Partial<CanvasSettings>) => void;
  /** The system asks for less motion, which this page cannot overrule. */
  reducedMotion: boolean;
  counts: Record<NodeStatus, number>;
  hiddenStatuses: ReadonlySet<NodeStatus>;
  onToggleStatus: (status: NodeStatus) => void;
  waves: readonly WaveFilter[];
  hiddenWaves: ReadonlySet<WaveFilter>;
  onToggleWave: (wave: WaveFilter) => void;
  onShowAll: () => void;
  zoom: number;
  onZoom: (amount: number) => void;
  onActualSize: () => void;
  onFit: () => void;
  canReset: boolean;
  onReset: () => void;
}

interface Option<T> {
  value: T;
  label: string;
  icon: typeof Workflow;
}
const MODES: Option<LayoutMode>[] = [
  { value: "lanes", label: "Phase / wave", icon: Workflow },
  { value: "compact", label: "Compact", icon: LayoutGrid },
];
/** The icons show the lanes: columns side by side, or rows from top to bottom. */
const ORIENTATIONS: Option<Orientation>[] = [
  { value: "horizontal", label: "Horizontal", icon: Columns3 },
  { value: "vertical", label: "Vertical", icon: Rows3 },
];

export function SettingsPanel(props: SettingsPanelProps) {
  const isFiltered = () => props.hiddenStatuses.size + props.hiddenWaves.size > 0;
  return (
    <aside
      id="canvas-settings"
      aria-label="Canvas settings"
      data-open={props.open ? "" : undefined}
      inert={!props.open}
      class="canvas-settings pelen-scrollbar z-20 space-y-5 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-lg"
    >
      <Group title="Layout">
        <Segmented
          label="Layout"
          options={MODES}
          value={props.settings.mode}
          onChange={(mode) => props.onChange({ mode })}
        />
        <Segmented
          label="Orientation"
          options={ORIENTATIONS}
          value={props.orientation}
          onChange={(orientation) => props.onChange({ orientation })}
        />
        <div class="space-y-2.5 pt-1 text-sm max-md:space-y-0">
          <Switch
            label="Lanes for phases and waves"
            checked={props.settings.lanes && props.settings.mode === "lanes"}
            disabled={props.settings.mode === "compact"}
            onChange={(lanes) => props.onChange({ lanes })}
          />
          <Switch
            label="Animations"
            checked={props.settings.animate && !props.reducedMotion}
            disabled={props.reducedMotion}
            onChange={(animate) => props.onChange({ animate })}
          />
          <Show when={props.reducedMotion}>
            <p class="text-xs text-muted-foreground">
              Off, as your system asks for reduced motion.
            </p>
          </Show>
        </div>
      </Group>

      <Group title="View">
        <div class="flex items-center gap-1.5">
          <ZoomButtons zoom={props.zoom} onZoom={props.onZoom} onActualSize={props.onActualSize} />
          <Button variant="outline" size="sm" class="press flex-1" onClick={() => props.onFit()}>
            <Maximize class="size-3.5" aria-hidden="true" />
            Fit
          </Button>
        </div>
        <Button
          variant="outline"
          size="sm"
          class="press w-full"
          disabled={!props.canReset}
          onClick={() => props.onReset()}
        >
          <RotateCcw class="size-3.5" aria-hidden="true" />
          Reset positions
        </Button>
      </Group>

      <Group
        title="Status"
        action={
          <Show when={isFiltered()}>
            <button
              type="button"
              onClick={() => props.onShowAll()}
              class="rounded-sm text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              Show all
            </button>
          </Show>
        }
      >
        <div class="grid grid-cols-2 gap-1" role="group" aria-label="Status filter">
          <For each={NODE_STATUSES}>
            {(status) => (
              <FilterButton
                pressed={!props.hiddenStatuses.has(status)}
                onClick={() => props.onToggleStatus(status)}
              >
                <Dynamic
                  component={STATUS_LOOKS[status].icon}
                  class={`size-3.5 shrink-0 ${STATUS_LOOKS[status].text}`}
                  aria-hidden="true"
                />
                <span class="flex-1 text-left">{STATUS_LOOKS[status].label}</span>
                <span class="text-muted-foreground tabular-nums">{props.counts[status]}</span>
              </FilterButton>
            )}
          </For>
        </div>
      </Group>

      <Show when={props.waves.length > 1}>
        <Group title="Waves">
          <div class="flex flex-wrap gap-1" role="group" aria-label="Wave filter">
            <For each={props.waves}>
              {(wave) => (
                <FilterButton
                  pressed={!props.hiddenWaves.has(wave)}
                  onClick={() => props.onToggleWave(wave)}
                >
                  {wave === "none" ? "No wave" : `Wave ${wave}`}
                </FilterButton>
              )}
            </For>
          </div>
        </Group>
      </Show>

      <Group title="Lines">
        <ul class="space-y-1.5 text-xs text-muted-foreground">
          <For each={LINES}>
            {({ label, kind, tone }) => (
              <li class="flex items-center gap-2.5">
                <svg class="h-3 w-10 shrink-0" viewBox="0 0 40 12" aria-hidden="true">
                  <g class="edge" data-kind={kind} data-tone={tone}>
                    <path class="edge-line" d="M1 6H31" />
                    <path class="edge-head" d="M39 6L30 1L30 11Z" />
                    <Show when={kind === "gates"}>
                      <path class="edge-gate" d="M15 1L20 6L15 11L10 6Z" />
                    </Show>
                  </g>
                </svg>
                {label}
              </li>
            )}
          </For>
        </ul>
      </Group>
    </aside>
  );
}

const LINES = [
  { label: "Depends on", kind: "depends_on", tone: "done" },
  { label: "Feeds", kind: "feeds", tone: "done" },
  { label: "Gate", kind: "gates", tone: "done" },
  { label: "Work is running at its end", kind: "depends_on", tone: "active" },
  { label: "Failed or blocked", kind: "depends_on", tone: "stuck" },
] as const;

export function ZoomButtons(props: {
  zoom: number;
  onZoom: (amount: number) => void;
  onActualSize: () => void;
}) {
  const button =
    "press grid h-8 min-w-8 place-items-center rounded-md text-foreground hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-11 max-md:min-w-10";
  return (
    <div
      class="flex items-center rounded-lg border border-border bg-background"
      role="group"
      aria-label="Zoom"
    >
      <button type="button" class={button} aria-label="Zoom out" onClick={() => props.onZoom(-0.3)}>
        <Minus class="size-3.5" aria-hidden="true" />
      </button>
      <button
        type="button"
        class={cn(button, "w-12 text-xs font-medium tabular-nums")}
        title="Zoom to 100%"
        onClick={() => props.onActualSize()}
      >
        {Math.round(props.zoom * 100)}%
      </button>
      <button type="button" class={button} aria-label="Zoom in" onClick={() => props.onZoom(0.3)}>
        <Plus class="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** One of a few, all in sight. */
function Segmented<T extends string>(props: {
  label: string;
  options: readonly Option<T>[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div
      class="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1"
      role="group"
      aria-label={props.label}
    >
      <For each={props.options}>
        {({ value, label, icon }) => (
          <button
            type="button"
            aria-pressed={props.value === value}
            onClick={() => props.onChange(value)}
            class="press inline-flex h-8 items-center justify-center gap-1.5 rounded-md text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm max-md:h-11"
          >
            <Dynamic component={icon} class="size-3.5" aria-hidden="true" />
            {label}
          </button>
        )}
      </For>
    </div>
  );
}

function FilterButton(props: ParentProps<{ pressed: boolean; onClick: () => void }>) {
  return (
    <button
      type="button"
      aria-pressed={props.pressed}
      onClick={() => props.onClick()}
      class={cn(
        "press inline-flex h-8 items-center gap-1.5 rounded-md border px-2 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:h-11",
        props.pressed
          ? "border-border bg-background text-foreground hover:bg-accent"
          : "border-dashed border-border text-muted-foreground line-through opacity-70 hover:opacity-100",
      )}
    >
      {props.children}
    </button>
  );
}

function Group(props: ParentProps<{ title: string; action?: JSX.Element }>) {
  return (
    <section class="space-y-2">
      <div class="flex items-center justify-between">
        <h2 class="text-xs font-semibold text-muted-foreground">{props.title}</h2>
        {props.action}
      </div>
      {props.children}
    </section>
  );
}
