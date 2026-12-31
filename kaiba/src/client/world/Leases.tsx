import KeyRound from "lucide-solid/icons/key-round";
import TimerOff from "lucide-solid/icons/timer-off";
import { createMemo, For, Show } from "solid-js";
import type { WorldLease } from "../../shared/contracts.ts";
import { formatCountdown } from "../dashboard/time.ts";
import { classLabel, leaseClock, leaseKey, leaseSubject } from "../dashboard/world.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { createReconciledList, sameItems } from "../lib/live.tsx";
import { AppLink } from "../lib/navigation.ts";
import { epicPath } from "../lib/route.ts";
import { Quiet } from "../ui.tsx";
import { Card } from "./Card.tsx";
import { bySoonestEnd } from "./order.ts";

/** Who holds what, and for how long. */
export function Leases(props: {
  leases: readonly WorldLease[];
  now: number;
  /** The epics that Kaiba knows. A lease can name another one, which has no page. */
  epicIds: ReadonlySet<string>;
}) {
  const sorted = createMemo(() => bySoonestEnd(props.leases, props.now), [], { equals: sameItems });
  const rows = createReconciledList(
    () => sorted().map((lease) => ({ key: leaseKey(lease), lease })),
    "key",
  );
  const stale = () => sorted().filter((lease) => leaseClock(lease, props.now).stale).length;
  return (
    <Card
      title="Leases"
      icon={KeyRound}
      aside={
        props.leases.length > 0 && (
          <>
            {props.leases.length} held
            <Show when={stale() > 0}>
              , <span class="font-medium text-warning">{stale()} stale</span>
            </Show>
          </>
        )
      }
    >
      <Show when={rows().length > 0} fallback={<Quiet>Nobody holds a lease.</Quiet>}>
        <ul class="grid gap-2 md:grid-cols-2 2xl:grid-cols-1">
          <For each={rows()}>
            {(row) => <Lease lease={row.lease} now={props.now} epicIds={props.epicIds} />}
          </For>
        </ul>
      </Show>
    </Card>
  );
}

function Lease(props: { lease: WorldLease; now: number; epicIds: ReadonlySet<string> }) {
  const clock = createMemo(() => leaseClock(props.lease, props.now));
  const left = () => formatCountdown(clock().remainingMs);
  return (
    <li
      data-lease={props.lease.class}
      data-stale={clock().stale ? "" : undefined}
      class={`rise relative min-w-0 overflow-hidden rounded-lg border px-3 pt-2.5 pb-3 ${clock().stale ? "border-dashed border-warning/70 bg-warning/10" : "border-border bg-background/60"}`}
    >
      <div class="flex items-start justify-between gap-2">
        <p class="min-w-0 text-sm leading-5 font-medium">
          {classLabel(props.lease.class)}
          <Show when={props.lease.scope}>
            {(scope) => (
              <span class="block truncate text-xs font-normal text-muted-foreground" title={scope()}>
                {scope()}
              </span>
            )}
          </Show>
        </p>
        <span class="flex shrink-0 items-center gap-2">
          <span class="rounded border border-muted-foreground/30 px-1.5 font-mono text-[10px] leading-4 text-muted-foreground">
            {props.lease.source}
          </span>
          <Show
            when={!clock().stale}
            fallback={<Pill look={{ icon: TimerOff, tint: TINTS.warn, label: "Stale" }} />}
          >
            <time
              dateTime={props.lease.expires_at}
              title={`Expires at ${props.lease.expires_at}`}
              aria-label={`Expires in ${left()}`}
              class="shrink-0 font-mono text-xs leading-5 font-medium tabular-nums"
            >
              {left()}
            </time>
          </Show>
        </span>
      </div>
      <p class="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
        <span class="font-medium break-all text-foreground">{props.lease.owner}</span>
        <Show when={props.lease.epic_id}>
          {(id) => (
            <>
              <span aria-hidden="true">·</span>
              <Show
                when={props.epicIds.has(id())}
                fallback={<span class="font-mono break-all">{id()}</span>}
              >
                <AppLink
                  href={epicPath(id(), "canvas")}
                  class="rounded-sm font-mono break-all text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  {id()}
                </AppLink>
              </Show>
            </>
          )}
        </Show>
        <span aria-hidden="true">·</span>
        <span class="tabular-nums">slot {props.lease.slot}</span>
        <Show when={leaseSubject(props.lease)}>
          {(subject) => (
            <>
              <span aria-hidden="true">·</span>
              <span class="tabular-nums">{subject()}</span>
            </>
          )}
        </Show>
      </p>
      <Show when={!clock().stale}>
        <span
          class="absolute bottom-0 left-0 h-0.5 bg-primary/70"
          style={{ width: `${clock().share * 100}%` }}
          aria-hidden="true"
        />
      </Show>
    </li>
  );
}
