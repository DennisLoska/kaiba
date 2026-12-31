import { Skeleton } from "@pelen/kit/ui";
import Clock from "lucide-solid/icons/clock";
import Database from "lucide-solid/icons/database";
import TimerOff from "lucide-solid/icons/timer-off";
import {
  type Accessor,
  createComputed,
  createMemo,
  For,
  Index,
  type JSX,
  Match,
  type ParentProps,
  Show,
  Switch,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import { formatGib } from "@pelen/kit/system";
import type { WorldLease, WorldQuota, WorldSnapshot } from "../../shared/contracts.ts";
import { formatClock, formatDay } from "../inspector/format.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { api } from "../lib/api.ts";
import { createLiveQuery, useLive } from "../lib/live.tsx";
import { AppLink } from "../lib/navigation.ts";
import { epicPath } from "../lib/route.ts";
import { POSTGRES_LOOKS, QUOTA_LOOKS } from "./looks.ts";
import { formatCountdown } from "./time.ts";
import {
  CLASS_LABELS,
  capacityGauges,
  type Gauge,
  hasRecovered,
  latestWorld,
  leaseClock,
  leaseKey,
  serverTime,
} from "./world.ts";

/** What the host has to share right now, and who holds it. */
export function WorldPanel(props: {
  now: Accessor<number>;
  /** The epics that Prime knows. A lease can name another one, which has no page. */
  epicIds: ReadonlySet<string>;
  class?: string;
}) {
  const live = useLive();
  // The stream sends the world, too. REST answers also while the stream is down.
  const loaded = createLiveQuery(
    async () => ({ snapshot: await api.world(), receivedAt: Date.now() }),
    () => false,
  );
  const received = createMemo(() => latestWorld(live.world(), loaded.data()));
  const world = () => received()?.snapshot;
  const serverNow = () => {
    const latest = received();
    return latest ? serverTime(latest, props.now()) : props.now();
  };

  return (
    <section
      aria-labelledby="world-title"
      class={`rounded-xl border border-border bg-card text-card-foreground shadow-sm ${props.class ?? ""}`}
    >
      <div class="flex items-center justify-between gap-2 px-4 pt-4 pb-3">
        <h2 id="world-title" class="text-base font-semibold tracking-tight">
          World state
        </h2>
        <Show when={live.status() === "reconnecting" && world()}>
          {(last) => (
            <Pill
              look={{
                icon: Clock,
                tint: TINTS.warn,
                label: `As of ${formatClock(last().ts)}`,
              }}
            />
          )}
        </Show>
      </div>
      <Switch
        fallback={
          <div class="space-y-3 px-4 pb-4" aria-busy="true" aria-label="Loading the world state">
            <Skeleton class="h-16 w-full" />
            <Skeleton class="h-32 w-full" />
            <Skeleton class="h-16 w-full" />
          </div>
        }
      >
        <Match when={world()}>
          {(snapshot) => (
            <div class="divide-y divide-border/70 border-t border-border/70">
              <Leases leases={snapshot().leases} now={serverNow()} epicIds={props.epicIds} />
              <Capacity capacity={snapshot().capacity} />
              <Services tmp={snapshot().tmp} postgres={snapshot().postgres} />
              <Quota quota={snapshot().quota} now={serverNow()} />
            </div>
          )}
        </Match>
        <Match when={loaded.error()}>
          <p role="alert" class="px-4 pb-4 text-sm text-muted-foreground">
            Unavailable. {String(loaded.error())}
          </p>
        </Match>
      </Switch>
    </section>
  );
}

function Group(props: ParentProps<{ title: string; aside?: JSX.Element }>) {
  return (
    <section class="px-4 py-3.5" aria-label={props.title}>
      <div class="mb-2.5 flex items-baseline justify-between gap-2">
        <h3 class="text-xs font-semibold text-muted-foreground">{props.title}</h3>
        <span class="text-xs text-muted-foreground tabular-nums">{props.aside}</span>
      </div>
      {props.children}
    </section>
  );
}

const Quiet = (props: ParentProps) => (
  <p class="text-sm text-muted-foreground">{props.children}</p>
);

function Leases(props: {
  leases: readonly WorldLease[];
  now: number;
  epicIds: ReadonlySet<string>;
}) {
  const [store, setStore] = createStore<{ rows: { key: string; lease: WorldLease }[] }>({
    rows: [],
  });
  createComputed(() => {
    const rows = props.leases.map((lease) => ({ key: leaseKey(lease), lease }));
    setStore("rows", reconcile(rows, { key: "key" }));
  });
  return (
    <Group title="Active leases" aside={props.leases.length || undefined}>
      <Show when={store.rows.length > 0} fallback={<Quiet>Nobody holds a lease.</Quiet>}>
        <ul class="space-y-2">
          <For each={store.rows}>
            {(row) => <Lease lease={row.lease} now={props.now} epicIds={props.epicIds} />}
          </For>
        </ul>
      </Show>
    </Group>
  );
}

function Lease(props: { lease: WorldLease; now: number; epicIds: ReadonlySet<string> }) {
  const clock = createMemo(() => leaseClock(props.lease, props.now));
  return (
    <li
      data-lease={props.lease.class}
      data-stale={clock().stale ? "" : undefined}
      class={`rise relative overflow-hidden rounded-lg border px-3 pt-2.5 pb-3 ${clock().stale ? "border-dashed border-warning/70 bg-warning/10" : "border-border bg-background/60"}`}
    >
      <div class="flex items-start justify-between gap-2">
        <p class="min-w-0 text-sm leading-5 font-medium">
          {CLASS_LABELS[props.lease.class]}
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
              aria-label={`Expires in ${formatCountdown(clock().remainingMs)}`}
              class="shrink-0 font-mono text-xs leading-5 font-medium tabular-nums"
            >
              {formatCountdown(clock().remainingMs)}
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

function Capacity(props: { capacity: WorldSnapshot["capacity"] }) {
  return (
    <Group title="Capacity">
      <ul class="space-y-3">
        <Index each={capacityGauges(props.capacity)}>
          {(gauge) => <CapacityRow gauge={gauge()} />}
        </Index>
      </ul>
    </Group>
  );
}

/** Beyond this, single slots are too small to count. */
const MAX_SLOTS = 12;

function CapacityRow(props: { gauge: Gauge }) {
  const known = () => (props.gauge.state === "known" ? props.gauge : undefined);
  const full = () => known()?.free === 0;
  const slots = () => Array.from({ length: Math.min(known()?.total ?? 0, MAX_SLOTS) });
  const filled = (index: number) => {
    const { used = 0, total = 1 } = known() ?? {};
    return index < Math.round((Math.min(used, total) / total) * slots().length);
  };
  return (
    <li data-capacity={props.gauge.key}>
      <div class="flex items-baseline justify-between gap-2 text-sm">
        <span class="min-w-0">
          {props.gauge.label}
          <Show when={props.gauge.scope}>
            {(scope) => <span class="block truncate text-xs text-muted-foreground">{scope()}</span>}
          </Show>
        </span>
        <span class="shrink-0 text-xs text-muted-foreground tabular-nums">
          <Switch fallback="Unknown">
            <Match when={known()}>
              {(gauge) => (
                <>
                  <span class="font-medium text-foreground">
                    {gauge().used} / {gauge().total}
                  </span>{" "}
                  used, {full() ? "none" : gauge().free} free
                </>
              )}
            </Match>
            <Match when={props.gauge.state === "idle"}>No repo holds it</Match>
          </Switch>
        </span>
      </div>
      <Show when={known()}>
        <div class="mt-1.5 flex gap-1" aria-hidden="true">
          <For each={slots()}>
            {(_, index) => (
              <span
                class={`h-1.5 flex-1 rounded-full transition-colors ${filled(index()) ? (full() ? "bg-warning" : "bg-primary") : "bg-muted-foreground/20"}`}
              />
            )}
          </For>
        </div>
      </Show>
    </li>
  );
}

function Services(props: Pick<WorldSnapshot, "tmp" | "postgres">) {
  return (
    <Group title="Shared services">
      <div class="space-y-3 text-sm">
        <div data-testid="tmp">
          <div class="flex items-baseline justify-between gap-2">
            <span class="font-mono text-[13px]">/tmp</span>
            <Show
              when={props.tmp}
              fallback={<span class="text-xs text-muted-foreground">Unavailable</span>}
            >
              {(tmp) => (
                <span class="text-xs text-muted-foreground tabular-nums">
                  <span class="font-medium text-foreground">{Math.round(tmp().used_percent)}%</span>{" "}
                  used, {formatGib(tmp().used_bytes, 1)} of {formatGib(tmp().total_bytes, 0)}
                </span>
              )}
            </Show>
          </div>
          <Show when={props.tmp}>
            {(tmp) => (
              <div
                role="progressbar"
                aria-label="Used space of /tmp"
                aria-valuemin="0"
                aria-valuemax="100"
                aria-valuenow={Math.round(tmp().used_percent)}
                class="mt-1.5 h-2 overflow-hidden rounded-full bg-muted-foreground/20"
              >
                <div
                  class={`h-full rounded-full ${tmp().used_percent >= 90 ? "bg-destructive" : tmp().used_percent >= 75 ? "bg-warning" : "bg-primary"}`}
                  style={{ width: `${Math.min(100, tmp().used_percent)}%` }}
                />
              </div>
            )}
          </Show>
        </div>
        <div class="flex items-center justify-between gap-2" data-testid="postgres">
          <span class="inline-flex items-center gap-1.5">
            <Database class="size-3.5 text-muted-foreground" aria-hidden="true" />
            Postgres
          </span>
          <Pill look={POSTGRES_LOOKS[props.postgres]} />
        </div>
      </div>
    </Group>
  );
}

function Quota(props: { quota: readonly WorldQuota[]; now: number }) {
  return (
    <Group title="Model quota">
      <Show when={props.quota.length > 0} fallback={<Quiet>No pool has run out.</Quiet>}>
        <ul class="space-y-2">
          <Index each={props.quota}>
            {(pool) => (
              <li
                data-quota={pool().pool}
                class="rounded-lg border border-border bg-background/60 px-3 py-2.5"
              >
                <div class="flex items-center justify-between gap-2">
                  <p class="min-w-0 truncate text-sm font-medium" title={pool().pool}>
                    {pool().pool}{" "}
                    <span class="text-xs font-normal text-muted-foreground">{pool().provider}</span>
                  </p>
                  <Pill look={QUOTA_LOOKS[hasRecovered(pool(), props.now) ? "recovered" : "exhausted"]} />
                </div>
                <p class="mt-1 text-xs text-muted-foreground">
                  <time dateTime={pool().retry_after} title={pool().retry_after}>
                    {hasRecovered(pool(), props.now)
                      ? `Back since ${formatDay(pool().retry_after)}, ${formatClock(pool().retry_after)}`
                      : `Back in ${formatCountdown(Date.parse(pool().retry_after) - props.now)}`}
                  </time>
                  <Show when={pool().note}>{(note) => <span> · {note()}</span>}</Show>
                </p>
              </li>
            )}
          </Index>
        </ul>
      </Show>
    </Group>
  );
}
