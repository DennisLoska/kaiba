import { IconAlert } from "@pelen/kit/ui";
import { Index, Match, Show, Switch } from "solid-js";
import type { WorldObserved, WorldObservedDevice } from "../../shared/contracts.ts";
import { holderLabel } from "../dashboard/gpu.ts";
import { deviceAge, UNHELD_TEXTS } from "../dashboard/world.ts";
import { Quiet } from "../ui.tsx";

/** The emulators that run, however they were started. Null when nobody can tell. */
export const Emulators = (props: { devices: WorldObserved["devices"]; now: number }) => (
  <Show
    when={props.devices?.length}
    fallback={<Quiet>{props.devices ? "Nothing running" : "Use unknown"}</Quiet>}
  >
    <ul class="grid gap-2 md:grid-cols-2">
      <Index each={props.devices}>
        {(device) => <Emulator device={device()} now={props.now} />}
      </Index>
    </ul>
  </Show>
);

/** An emulator that runs, and who holds it. One that nobody holds is only reported. */
function Emulator(props: { device: WorldObservedDevice; now: number }) {
  /** The reason, if it is one to warn about. */
  const warning = () => (props.device.unheld === "unclear" ? null : props.device.unheld);
  return (
    <li
      data-emulator={props.device.name}
      data-unleased={warning() ? "" : undefined}
      data-unheld={warning() ?? undefined}
      class="min-w-0 rounded-lg border border-border bg-background/60 px-3 py-2.5 text-xs text-muted-foreground"
    >
      <div class="flex items-baseline justify-between gap-2">
        <span class="min-w-0 text-sm leading-5 font-medium text-foreground [overflow-wrap:anywhere]">
          {props.device.name}
        </span>
        <span
          class="shrink-0 tabular-nums"
          title={props.device.started_at ? `Started at ${props.device.started_at}` : undefined}
        >
          {deviceAge(props.device.started_at, props.now)}
        </span>
      </div>
      <p class="mt-0.5 [overflow-wrap:anywhere]">
        <span class="font-mono">{props.device.serial ?? "serial unknown"}</span>
        <Show when={props.device.holder}>
          {(holder) => (
            <>
              <span aria-hidden="true"> · </span>
              held by <span class="text-foreground">{holderLabel(holder())}</span>
            </>
          )}
        </Show>
      </p>
      <Switch>
        <Match when={warning()}>
          {(reason) => (
            <div class="mt-1.5 flex items-start gap-1.5 rounded-md border border-warning/50 bg-warning/10 px-2 py-1 text-warning">
              <IconAlert class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
              <p class="min-w-0 [overflow-wrap:anywhere]">
                <span class="font-medium">Nobody holds it</span>
                <span class="block">{UNHELD_TEXTS[reason()]}</span>
              </p>
            </div>
          )}
        </Match>
        <Match when={props.device.unheld === "unclear"}>
          <p class="mt-1">{UNHELD_TEXTS.unclear}</p>
        </Match>
      </Switch>
    </li>
  );
}
