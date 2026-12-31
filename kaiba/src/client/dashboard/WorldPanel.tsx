import { formatGib } from "@pelen/kit/system";
import { IconAlert, Skeleton } from "@pelen/kit/ui";
import Clock from "lucide-solid/icons/clock";
import Database from "lucide-solid/icons/database";
import TimerOff from "lucide-solid/icons/timer-off";
import {
  type Accessor,
  createMemo,
  For,
  Index,
  type JSX,
  Match,
  type ParentProps,
  Show,
  Switch,
} from "solid-js";
import type {
  WorldAgents,
  WorldLease,
  WorldObserved,
  WorldObservedDevice,
  WorldQuota,
  WorldSnapshot,
} from "../../shared/contracts.ts";
import { formatClock, formatDateTime } from "../inspector/format.ts";
import { Pill, TINTS } from "../inspector/looks.tsx";
import { api } from "../lib/api.ts";
import { createLiveQuery, createReconciledList, useLive } from "../lib/live.tsx";
import { AppLink } from "../lib/navigation.ts";
import { epicPath } from "../lib/route.ts";
import { PanelGroup, Quiet } from "../ui.tsx";
import { GpuMemory } from "./GpuMemory.tsx";
import { holderLabel, reservedLabel, usedShare } from "./gpu.ts";
import { POSTGRES_LOOKS, QUOTA_LOOKS } from "./looks.ts";
import { formatCountdown } from "./time.ts";
import {
  AGENT_LABELS,
  capacityGauges,
  classLabel,
  deviceAge,
  type Gauge,
  latestWorld,
  leaseClock,
  leaseKey,
  leaseSubject,
  quotaState,
  serverTime,
  UNHELD_TEXTS,
  usageLines,
} from "./world.ts";

/** What the host has to share right now, and who holds it. */
export function WorldPanel(props: {
  now: Accessor<number>;
  /** The epics that Kaiba knows. A lease can name another one, which has no page. */
  epicIds: ReadonlySet<string>;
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
      class="min-w-0 rounded-xl border border-border bg-card text-card-foreground shadow-sm"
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
              <Group title="GPU memory" aside={snapshot().gpus?.length || undefined}>
                <GpuMemory gpus={snapshot().gpus} />
              </Group>
              <Capacity
                capacity={snapshot().capacity}
                observed={snapshot().observed}
                now={serverNow()}
              />
              <Agents agents={snapshot().agents} />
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

const Group = (props: ParentProps<{ title: string; aside?: JSX.Element }>) => (
  <PanelGroup
    {...props}
    labeled
    class="px-4 py-3.5"
    headerClass="mb-2.5 items-baseline text-xs text-muted-foreground tabular-nums"
  />
);

function Leases(props: {
  leases: readonly WorldLease[];
  now: number;
  epicIds: ReadonlySet<string>;
}) {
  const rows = createReconciledList(
    () => props.leases.map((lease) => ({ key: leaseKey(lease), lease })),
    "key",
  );
  return (
    <Group title="Active leases" aside={props.leases.length || undefined}>
      <Show when={rows().length > 0} fallback={<Quiet>Nobody holds a lease.</Quiet>}>
        <ul class="space-y-2">
          <For each={rows()}>
            {(row) => <Lease lease={row.lease} now={props.now} epicIds={props.epicIds} />}
          </For>
        </ul>
      </Show>
    </Group>
  );
}

function Lease(props: { lease: WorldLease; now: number; epicIds: ReadonlySet<string> }) {
  const clock = createMemo(() => leaseClock(props.lease, props.now));
  const left = () => formatCountdown(clock().remainingMs);
  return (
    <li
      data-lease={props.lease.class}
      data-stale={clock().stale ? "" : undefined}
      class={`rise relative overflow-hidden rounded-lg border px-3 pt-2.5 pb-3 ${clock().stale ? "border-dashed border-warning/70 bg-warning/10" : "border-border bg-background/60"}`}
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

const Capacity = (props: {
  capacity: WorldSnapshot["capacity"];
  observed: readonly WorldObserved[];
  now: number;
}) => {
  const observedByClass = createMemo(
    () => new Map<string, WorldObserved>(props.observed.map((entry) => [entry.class, entry])),
  );
  return (
    <Group title="Capacity">
      <ul class="space-y-3">
        <Index each={capacityGauges(props.capacity)}>
          {(gauge) => (
            <CapacityRow
              gauge={gauge()}
              observed={observedByClass().get(gauge().key)}
              now={props.now}
            />
          )}
        </Index>
      </ul>
    </Group>
  );
};

/** Beyond this, single slots are too small to count. */
const MAX_SLOTS = 12;

function CapacityRow(props: { gauge: Gauge; observed?: WorldObserved; now: number }) {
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
                  leased, {full() ? "none" : gauge().free} free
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
      <Show when={props.observed}>
        {(observed) => (
          <div data-observed={props.gauge.key} class="mt-1.5 text-xs text-muted-foreground">
            <Show
              when={observed().devices?.length}
              fallback={observed().devices ? "Nothing running" : "Use unknown"}
            >
              <ul class="divide-y divide-border/70 border-t border-border/70">
                <Index each={observed().devices}>
                  {(device) => <Emulator device={device()} now={props.now} />}
                </Index>
              </ul>
            </Show>
          </div>
        )}
      </Show>
    </li>
  );
}

/** An emulator that runs, and who holds it. One that nobody holds is only reported. */
function Emulator(props: { device: WorldObservedDevice; now: number }) {
  /** The reason, if it is one to warn about. */
  const warning = () => (props.device.unheld === "unclear" ? null : props.device.unheld);
  return (
    <li
      data-emulator={props.device.name}
      data-unleased={warning() ? "" : undefined}
      data-unheld={warning() ?? undefined}
      class="py-2 last:pb-0"
    >
      <div class="flex items-baseline justify-between gap-2">
        <span class="min-w-0 font-medium text-foreground [overflow-wrap:anywhere]">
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

/** The used part of the bar, and the reserved part in a lighter shade of it. */
function tmpColors(usedPercent: number): { used: string; reserved: string } {
  if (usedPercent >= 90) return { used: "bg-destructive", reserved: "bg-destructive/40" };
  if (usedPercent >= 75) return { used: "bg-warning", reserved: "bg-warning/40" };
  return { used: "bg-primary", reserved: "bg-primary/40" };
}

function TmpSpace(props: { tmp: NonNullable<WorldSnapshot["tmp"]> }) {
  const colors = () => tmpColors(props.tmp.used_percent);
  const used = () => Math.min(100, props.tmp.used_percent);
  const reserved = () =>
    Math.min(
      100 - used(),
      (usedShare(props.tmp.reserved_bytes, props.tmp.total_bytes) ?? 0) * 100,
    );
  const reservedText = () =>
    props.tmp.reserved_bytes > 0 ? reservedLabel(props.tmp.reserved_bytes) : null;
  return (
    <>
      <Show when={reservedText()}>
        {(text) => <p class="text-right text-xs text-muted-foreground tabular-nums">{text()}</p>}
      </Show>
      <div
        role="progressbar"
        aria-label="Used space of /tmp"
        aria-valuemin="0"
        aria-valuemax="100"
        aria-valuenow={Math.round(props.tmp.used_percent)}
        aria-valuetext={[`${Math.round(props.tmp.used_percent)}% used`, reservedText()]
          .filter(Boolean)
          .join(", ")}
        class="mt-1.5 flex h-2 overflow-hidden rounded-full bg-muted-foreground/20"
      >
        <div class={`h-full ${colors().used}`} style={{ width: `${used()}%` }} />
        <div class={`h-full ${colors().reserved}`} style={{ width: `${reserved()}%` }} />
      </div>
    </>
  );
}

const Services = (props: Pick<WorldSnapshot, "tmp" | "postgres">) => (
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
        <Show when={props.tmp}>{(tmp) => <TmpSpace tmp={tmp()} />}</Show>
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

const Agents = (props: { agents: readonly WorldAgents[] }) => (
  <Group title="Running agents">
    <ul class="space-y-1.5">
      <Index each={props.agents}>
        {(agent) => (
          <li
            data-agent={agent().provider}
            class="flex items-baseline justify-between gap-2 text-sm"
          >
            {AGENT_LABELS[agent().provider]}
            <span class="text-xs text-muted-foreground tabular-nums">
              {agent().running === null ? "Unknown" : agent().running || "None"}
            </span>
          </li>
        )}
      </Index>
    </ul>
  </Group>
);

const Quota = (props: { quota: readonly WorldQuota[]; now: number }) => (
  <Group title="Model quota">
    <Show when={props.quota.length > 0} fallback={<Quiet>No pool is known.</Quiet>}>
      <ul class="space-y-2">
        <Index each={props.quota}>
          {(pool) => {
            const state = createMemo(() => quotaState(pool(), props.now));
            return (
              <li
                data-quota={pool().pool}
                class="rounded-lg border border-border bg-background/60 px-3 py-2.5"
              >
                <div class="flex items-center justify-between gap-2">
                  <p class="min-w-0 truncate text-sm font-medium" title={pool().pool}>
                    {pool().pool}{" "}
                    <span class="text-xs font-normal text-muted-foreground">{pool().provider}</span>
                  </p>
                  <Pill look={QUOTA_LOOKS[state()]} />
                </div>
                <Show when={pool().retry_after}>
                  {(retryAfter) => (
                    <p class="mt-1 text-xs text-muted-foreground">
                      <time dateTime={retryAfter()} title={retryAfter()}>
                        {state() === "recovered"
                          ? `Back since ${formatDateTime(retryAfter())}`
                          : `Back in ${formatCountdown(Date.parse(retryAfter()) - props.now)}`}
                      </time>
                      <Show when={pool().note}>{(note) => <span> · {note()}</span>}</Show>
                    </p>
                  )}
                </Show>
                <Index each={usageLines(pool(), props.now)}>
                  {(line) => (
                    <p class="mt-1 text-xs text-muted-foreground tabular-nums">{line()}</p>
                  )}
                </Index>
              </li>
            );
          }}
        </Index>
      </ul>
    </Show>
  </Group>
);
