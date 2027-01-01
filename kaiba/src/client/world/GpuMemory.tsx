import { IconAlert } from "@pelen/kit/ui";
import Hourglass from "lucide-solid/icons/hourglass";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createMemo, Index, Match, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { WorldGpu, WorldGpuWorkload, WorldWait } from "../../shared/contracts.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { Quiet } from "../ui.tsx";
import {
  cardSize,
  changeLabel,
  holderLabel,
  reservedLabel,
  unclaimedState,
  usedShare,
  workloadSize,
} from "../dashboard/gpu.ts";
import { WaitingCount } from "./WaitingCount.tsx";
import { waitsForWorkload } from "./waiting.ts";

/** What holds the memory of each card, and who has a claim on it. */
export const GpuMemory = (props: {
  gpus: readonly WorldGpu[] | null;
  waits: readonly WorldWait[];
}) => (
  <Show when={props.gpus} fallback={<Quiet>Unavailable</Quiet>}>
    {(gpus) => (
      <Show when={gpus().length > 0} fallback={<Quiet>No GPU found.</Quiet>}>
        <ul class="gap-2 space-y-2 md:columns-2">
          <Index each={gpus()}>{(gpu) => <Gpu gpu={gpu()} waits={props.waits} />}</Index>
        </ul>
      </Show>
    )}
  </Show>
);

function Gpu(props: { gpu: WorldGpu; waits: readonly WorldWait[] }) {
  const used = () => usedShare(props.gpu.used_bytes, props.gpu.total_bytes);
  const reserved = () =>
    Math.min(1 - (used() ?? 0), usedShare(props.gpu.reserved_bytes, props.gpu.total_bytes) ?? 0);
  const size = () =>
    props.gpu.reserved_bytes > 0
      ? `${cardSize(props.gpu)}, ${reservedLabel(props.gpu.reserved_bytes)}`
      : cardSize(props.gpu);
  return (
    <li
      data-gpu={props.gpu.id}
      class="break-inside-avoid rounded-lg border border-border bg-background/60 px-3 py-2.5"
    >
      <p class="text-sm leading-5 font-medium [overflow-wrap:anywhere]" title={props.gpu.id}>
        {props.gpu.name}
      </p>
      <p class="flex flex-wrap justify-between gap-x-2 text-xs text-muted-foreground tabular-nums">
        <span>{cardSize(props.gpu)}</span>
        <Show when={props.gpu.reserved_bytes > 0}>
          <span>{reservedLabel(props.gpu.reserved_bytes)}</span>
        </Show>
      </p>
      <Show when={used() !== null}>
        <div
          role="progressbar"
          aria-label={`Used memory of ${props.gpu.name}`}
          aria-valuemin="0"
          aria-valuemax="100"
          aria-valuenow={Math.round((used() ?? 0) * 100)}
          aria-valuetext={size()}
          class="mt-1.5 flex h-2 overflow-hidden rounded-full bg-muted-foreground/20"
        >
          <div class="h-full bg-primary" style={{ width: `${(used() ?? 0) * 100}%` }} />
          <div class="h-full bg-primary/40" style={{ width: `${reserved() * 100}%` }} />
        </div>
      </Show>
      <Show when={!props.gpu.measured}>
        <p class="mt-1.5 text-xs text-muted-foreground">
          The memory of single programs is unknown.
        </p>
      </Show>
      <Show when={props.gpu.workloads.length > 0}>
        <ul class="mt-2 divide-y divide-border/70 border-t border-border/70">
          <Index each={props.gpu.workloads}>
            {(workload) => (
              <Workload
                workload={workload()}
                total={props.gpu.total_bytes}
                waiting={waitsForWorkload(workload(), props.gpu.id, props.waits)}
              />
            )}
          </Index>
        </ul>
      </Show>
    </li>
  );
}

function Workload(props: {
  workload: WorldGpuWorkload;
  total: number | null;
  /** How many agents want it, or the room that it takes. */
  waiting: number;
}) {
  const unclaimed = createMemo(() => unclaimedState(props.workload));
  return (
    <li data-workload={props.workload.name} class="py-2 text-xs text-muted-foreground last:pb-0">
      <div class="flex items-baseline justify-between gap-2">
        <span class="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">
          {props.workload.name}
        </span>
        <span class="shrink-0 text-right tabular-nums">
          {workloadSize(props.workload, props.total)}
          <Show when={props.workload.reserved_bytes > 0}>
            <span class="block">{reservedLabel(props.workload.reserved_bytes)}</span>
          </Show>
        </span>
      </div>
      <Index each={props.workload.uses}>
        {(use) => (
          <div class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span class="min-w-0 [overflow-wrap:anywhere]">{holderLabel(use())}</span>
            <Show when={use().changed}>
              {(changed) => (
                <span data-changed={changed()} class="inline-flex">
                  <Pill
                    look={{ icon: IconAlert, tint: TINTS.warn, label: `Changed: ${changed()}` }}
                  />
                </span>
              )}
            </Show>
          </div>
        )}
      </Index>
      <Show when={props.waiting > 0}>
        <p class="mt-1 flex">
          <WaitingCount count={props.waiting} />
        </p>
      </Show>
      <Show when={props.workload.change}>
        {(change) => (
          <div
            data-change={change().state}
            class={`mt-1.5 flex items-start gap-1.5 rounded-md border px-2 py-1 ${TINTS.info}`}
          >
            <Dynamic
              component={change().state === "held" ? RefreshCw : Hourglass}
              class="mt-0.5 size-3.5 shrink-0"
              aria-hidden="true"
            />
            <p class="min-w-0 [overflow-wrap:anywhere]">
              <span class="font-medium">{changeLabel(change())}</span>
              <Show when={change().note}>
                {(note) => <span class="block text-muted-foreground">{note()}</span>}
              </Show>
            </p>
          </div>
        )}
      </Show>
      <Switch>
        <Match when={unclaimed() === "active"}>
          <p class="mt-1 flex" data-unclaimed="active">
            <Pill look={{ icon: IconAlert, tint: TINTS.warn, label: "In use without a claim" }} />
          </p>
        </Match>
        <Match when={unclaimed() === "idle"}>
          <p class="mt-1">Loaded and idle</p>
        </Match>
        <Match when={unclaimed() === "unknown"}>
          <p class="mt-1">No claim</p>
        </Match>
      </Switch>
    </li>
  );
}
