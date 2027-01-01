import GaugeIcon from "lucide-solid/icons/gauge";
import { For, Index, Match, Show, Switch } from "solid-js";
import type { ObservedClass, WorldSnapshot } from "../../shared/contracts.ts";
import { capacityGauges, type Gauge } from "../dashboard/world.ts";
import { PanelGroup } from "../ui.tsx";
import { PART } from "./arrival.ts";
import { Card } from "./Card.tsx";
import { Emulators } from "./Emulators.tsx";
import { partId } from "./parts.ts";
import { WaitingCount } from "./WaitingCount.tsx";
import { waitsForCapacity } from "./waiting.ts";

/** What the host has to give, what of it is leased, and which emulators really run. */
export const Capacity = (
  props: Pick<WorldSnapshot, "capacity" | "observed" | "waits"> & { now: number },
) => (
  <Card title="Capacity" icon={GaugeIcon} scrolls>
    <ul class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7.5rem),1fr))] items-start gap-x-4 gap-y-2 max-md:grid-cols-1">
      <Index each={capacityGauges(props.capacity)}>
        {(gauge) => (
          <CapacityRow
            gauge={gauge()}
            waiting={waitsForCapacity(
              gauge().key,
              props.capacity.map(({ class: key }) => key),
              props.waits,
            )}
          />
        )}
      </Index>
    </ul>
    <Index each={props.observed}>
      {(observed) => (
        <PanelGroup
          title={RUNNING_TITLES[observed().class]}
          count={observed().devices?.length || undefined}
          labeled
          class="mt-2.5"
          headerClass="mb-1"
        >
          <div id={partId("emulators")} class={`rounded-lg ${PART}`} data-observed={observed().class}>
            <Emulators devices={observed().devices} now={props.now} />
          </div>
        </PanelGroup>
      )}
    </Index>
  </Card>
);

const RUNNING_TITLES: Record<ObservedClass, string> = { emulators: "Running emulators" };

/** Beyond this, single slots are too small to count. */
const MAX_SLOTS = 12;

function CapacityRow(props: { gauge: Gauge; waiting: number }) {
  /** While all of it is taken, each lease says who waits for it. */
  const waiting = () => (full() ? 0 : props.waiting);
  const known = () => (props.gauge.state === "known" ? props.gauge : undefined);
  const full = () => known()?.free === 0;
  const slots = () => Array.from({ length: Math.min(known()?.total ?? 0, MAX_SLOTS) });
  const filled = (index: number) => {
    const { used = 0, total = 1 } = known() ?? {};
    return index < Math.round((Math.min(used, total) / total) * slots().length);
  };
  return (
    <li data-capacity={props.gauge.key}>
      <div class="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        <span class="min-w-0">
          {props.gauge.label}
          <Show when={props.gauge.scope}>
            {(scope) => (
              <span class="text-xs [overflow-wrap:anywhere] text-muted-foreground"> {scope()}</span>
            )}
          </Show>
        </span>
        <span class="text-xs text-muted-foreground tabular-nums">
          <Switch fallback="Unknown">
            <Match when={known()}>
              {(gauge) => (
                <>
                  <span class="font-medium text-foreground">
                    {gauge().used} / {gauge().total}
                  </span>{" "}
                  leased, {full() ? "none" : gauge().free} free
                </>
              )}
            </Match>
            <Match when={props.gauge.state === "idle"}>No repo holds it</Match>
          </Switch>
        </span>
      </div>
      <Show when={known()}>
        <div class="mt-1 flex gap-1" aria-hidden="true">
          <For each={slots()}>
            {(_, index) => (
              <span
                class={`h-1.5 flex-1 rounded-full transition-colors ${filled(index()) ? (full() ? "bg-warning" : "bg-primary") : "bg-muted-foreground/20"}`}
              />
            )}
          </For>
        </div>
      </Show>
      <Show when={waiting() > 0}>
        <p class="mt-1 flex">
          <WaitingCount count={waiting()} />
        </p>
      </Show>
    </li>
  );
}
