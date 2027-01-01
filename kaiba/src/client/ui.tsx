import { Alert, AlertDescription, AlertTitle, Button, cn, Input } from "@pelen/kit/ui";
import FileText from "lucide-solid/icons/file-text";
import ListTree from "lucide-solid/icons/list-tree";
import Search from "lucide-solid/icons/search";
import Workflow from "lucide-solid/icons/workflow";
import { type Accessor, type JSX, Match, type ParentProps, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { Hazard } from "../shared/contracts.ts";
import { timeAgo } from "./dashboard/time.ts";
import { formatClock, formatDateTime, shortSha } from "./inspector/format.ts";
import type { EpicView } from "./lib/route.ts";
import { createEpicData, type EpicData } from "./replay/epic-data.ts";
import type { Timeline } from "./replay/timeline.ts";

export const EPIC_VIEW_TABS: readonly { view: EpicView; label: string; icon: typeof Workflow }[] = [
  { view: "canvas", label: "Canvas", icon: Workflow },
  { view: "sequence", label: "Sequence", icon: ListTree },
  { view: "summary", label: "Summary", icon: FileText },
];

export const LoadAlert = (props: { title: string; error: unknown; onRetry?: () => void }) => (
  <Alert variant="destructive">
    <AlertTitle>{props.title}</AlertTitle>
    <AlertDescription>
      <p>{String(props.error)}</p>
      <Show when={props.onRetry}>
        {(retry) => (
          <Button variant="outline" size="sm" class="mt-2" onClick={() => retry()()}>
            Try again
          </Button>
        )}
      </Show>
    </AlertDescription>
  </Alert>
);

export function EpicLoader(props: {
  epicId: string;
  loading: JSX.Element;
  children: (
    timeline: Accessor<Timeline>,
    hazards: Accessor<Hazard[]>,
    data: EpicData,
  ) => JSX.Element;
}) {
  const data = createEpicData(props.epicId);
  return (
    <Switch fallback={props.loading}>
      <Match when={data.timeline()}>{(timeline) => props.children(timeline, data.hazards, data)}</Match>
      <Match when={data.error()}>
        <div class="mx-auto w-full max-w-2xl px-4 py-10">
          <LoadAlert title="This epic could not be loaded" error={data.error()} />
        </div>
      </Match>
    </Switch>
  );
}

export function Moment(props: {
  ts: string;
  prefix?: string;
  clockOnly?: boolean;
  relativeTo?: number;
  class?: string;
}) {
  const body = () =>
    props.relativeTo !== undefined
      ? timeAgo(props.ts, props.relativeTo)
      : props.clockOnly
        ? formatClock(props.ts)
        : formatDateTime(props.ts);
  const title = () =>
    props.relativeTo !== undefined ? `${formatDateTime(props.ts)} (${props.ts})` : props.ts;
  return (
    <time dateTime={props.ts} title={title()} class={props.class}>
      {props.prefix ? `${props.prefix} ${body()}` : body()}
    </time>
  );
}

export const Sha = (props: { sha: string; class?: string }) => (
  <code title={props.sha} class={cn("font-mono text-xs", props.class)}>
    {shortSha(props.sha)}
  </code>
);

export const PanelGroup = (
  props: ParentProps<{
    title: string;
    heading?: "h2" | "h3";
    aside?: JSX.Element;
    count?: number;
    labeled?: boolean;
    class?: string;
    headerClass?: string;
  }>,
) => (
  <section class={props.class} aria-label={props.labeled ? props.title : undefined}>
    <div class={cn("mb-2 flex items-center justify-between gap-2", props.headerClass)}>
      <Dynamic
        component={props.heading ?? "h3"}
        class="flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"
      >
        {props.title}
        <Show when={props.count !== undefined}>
          <span class="rounded-full bg-muted px-1.5 text-[11px] tabular-nums">{props.count}</span>
        </Show>
      </Dynamic>
      {props.aside}
    </div>
    {props.children}
  </section>
);

export const Quiet = (props: ParentProps) => (
  <p class="text-sm text-muted-foreground">{props.children}</p>
);

export const SearchField = (props: {
  label: string;
  placeholder: string;
  value: string;
  onInput: (value: string) => void;
  class?: string;
  inputClass?: string;
}) => (
  <div class={cn("relative", props.class)}>
    <Search
      class="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
      aria-hidden="true"
    />
    {/* iOS zooms into a field with text below 16px. */}
    <Input
      type="search"
      aria-label={props.label}
      placeholder={props.placeholder}
      value={props.value}
      onInput={(event) => props.onInput(event.currentTarget.value)}
      class={cn("pl-9", props.inputClass)}
    />
  </div>
);
