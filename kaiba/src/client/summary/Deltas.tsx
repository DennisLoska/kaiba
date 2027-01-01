import { DataTable, type DataTableColumn } from "@pelen/kit/ui";
import { For, type JSX } from "solid-js";
import type { SummaryDelta } from "../../shared/contracts.ts";
import { Pill } from "../inspector/looks.tsx";
import { type Bar, compareDelta, formatAmount, formatChange, formatPercent } from "./deltas.ts";
import { OUTCOME_LOOKS } from "./looks.ts";
import { Section } from "./Section.tsx";

const BETTER = { lower: "Lower", higher: "Higher", neutral: "Neither" } as const;
const BETTER_SENTENCE = {
  lower: "Lower is better",
  higher: "Higher is better",
  neutral: "Neither is better",
} as const;

const COLUMNS: DataTableColumn<SummaryDelta>[] = [
  { key: "metric", header: "Metric", class: "font-medium" },
  {
    key: "before",
    header: "Before",
    align: "right",
    cell: (delta) => <Num>{formatAmount(delta.before, null)}</Num>,
  },
  {
    key: "after",
    header: "After",
    align: "right",
    cell: (delta) => <Num>{formatAmount(delta.after, null)}</Num>,
  },
  {
    key: "change",
    header: "Change",
    align: "right",
    cell: (delta) => <Num>{formatChange(delta.after - delta.before, null)}</Num>,
  },
  { key: "unit", header: "Unit", cell: (delta) => delta.unit ?? "Count" },
  { key: "better", header: "Better", cell: (delta) => BETTER[delta.better] },
  {
    key: "outcome",
    header: "Result",
    cell: (delta) => <Pill look={OUTCOME_LOOKS[compareDelta(delta).outcome]} />,
  },
];

const Num = (props: { children: JSX.Element }) => (
  <span class="whitespace-nowrap tabular-nums">{props.children}</span>
);

export function Deltas(props: { deltas: readonly SummaryDelta[] }) {
  return (
    <Section title="Before and after" empty={props.deltas.length === 0}>
      <ul class="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        <For each={props.deltas}>{(delta) => <DeltaCard delta={delta} />}</For>
      </ul>
      {/* The cards already say all of this, and a phone has no room for it twice. */}
      <DataTable
        class="mt-4 max-sm:hidden"
        rows={props.deltas}
        columns={COLUMNS}
        getRowId={({ metric }, index) => `${index}:${metric}`}
      />
    </Section>
  );
}

function DeltaCard(props: { delta: SummaryDelta }) {
  const view = () => compareDelta(props.delta);
  const look = () => OUTCOME_LOOKS[view().outcome];
  const headline = () => {
    const { percent, change } = view();
    return percent === null ? formatChange(change, props.delta.unit) : formatPercent(percent);
  };
  return (
    <li
      data-delta={props.delta.metric}
      class="rounded-xl border border-border bg-card p-4 text-card-foreground shadow-sm"
    >
      <div class="flex items-start justify-between gap-2">
        <h3 class="text-sm font-medium text-muted-foreground">{props.delta.metric}</h3>
        <Pill look={look()} />
      </div>
      <p class="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span class="text-2xl font-semibold tracking-tight tabular-nums">{headline()}</span>
        <span class="text-xs text-muted-foreground">{BETTER_SENTENCE[props.delta.better]}</span>
      </p>
      <div class="mt-3 grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 text-xs">
        <DeltaBar
          label="Before"
          bar={view().before}
          value={formatAmount(props.delta.before, props.delta.unit)}
          fill="bg-muted-foreground/45"
        />
        <DeltaBar
          label="After"
          bar={view().after}
          value={formatAmount(props.delta.after, props.delta.unit)}
          fill={look().bar}
        />
      </div>
    </li>
  );
}

function DeltaBar(props: { label: string; bar: Bar; value: string; fill: string }) {
  return (
    <>
      <span class="text-muted-foreground">{props.label}</span>
      <span class="relative h-2.5 overflow-hidden rounded-sm bg-muted-foreground/15" aria-hidden="true">
        <span
          class={`delta-bar absolute inset-y-0 rounded-sm ${props.fill}`}
          style={{ left: `${props.bar.start}%`, width: `${props.bar.size}%` }}
        />
      </span>
      <span class="text-right font-medium tabular-nums">{props.value}</span>
    </>
  );
}
