import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  buttonVariants,
  Skeleton,
} from "@pelen/kit/ui";
import CalendarCheck from "lucide-solid/icons/calendar-check";
import FileClock from "lucide-solid/icons/file-clock";
import FolderGit2 from "lucide-solid/icons/folder-git-2";
import GitCommitHorizontal from "lucide-solid/icons/git-commit-horizontal";
import Lightbulb from "lucide-solid/icons/lightbulb";
import NotebookPen from "lucide-solid/icons/notebook-pen";
import Tag from "lucide-solid/icons/tag";
import { For, type JSX, Match, type ParentProps, Show, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import { ConnectionBanner } from "../ConnectionBanner.tsx";
import type {
  EpicDetail,
  EpicState,
  ExecutiveSummary,
  SummaryHealth,
  SummaryKpi,
} from "../../shared/contracts.ts";
import { toListItem } from "../../shared/epic-list.ts";
import { ProgressLine } from "../dashboard/EpicCard.tsx";
import { epicProgress } from "../dashboard/epics.ts";
import { EPIC_STATUS_LOOKS } from "../dashboard/looks.ts";
import { ExternalLink } from "../inspector/ExternalLink.tsx";
import { formatClock, formatDay, shortSha } from "../inspector/format.ts";
import { type Icon, Pill, ProvenanceBadge } from "../inspector/looks.tsx";
import { ApiError, api } from "../lib/api.ts";
import { aboutEpic, createLiveQuery } from "../lib/live.tsx";
import { AppLink } from "../lib/navigation.ts";
import { epicPath } from "../lib/route.ts";
import { Deltas } from "./Deltas.tsx";
import { HEALTH_LOOKS, SUMMARY_STATUS_LOOKS, TONE_LOOKS } from "./looks.ts";
import { Linked, MergedPrs } from "./MergedPrs.tsx";
import { Section } from "./Section.tsx";
import { Showcase } from "./Showcase.tsx";
import "./summary.css";

interface Page {
  detail: EpicDetail;
  /** `undefined` until the epic has one. */
  summary: ExecutiveSummary | undefined;
}

/** Asks for the summary only when there is one, so an epic in progress causes no failed request. */
async function loadPage(epicId: string, last: ExecutiveSummary | undefined): Promise<Page> {
  const detail = await api.epic(epicId);
  if (!detail.has_summary) return { detail, summary: undefined };
  try {
    const summary = await api.summary(epicId);
    // Most events do not touch the summary. The same object keeps every element of the page.
    const same = JSON.stringify(summary) === JSON.stringify(last);
    return { detail, summary: same ? last : summary };
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return { detail, summary: undefined };
    throw error;
  }
}

export default function SummaryView(props: { epicId: string }) {
  let last: ExecutiveSummary | undefined;
  const page = createLiveQuery(async () => {
    const next = await loadPage(props.epicId, last);
    last = next.summary;
    return next;
  }, aboutEpic(props.epicId));
  return (
    <div class="mx-auto w-full max-w-6xl space-y-8 px-4 py-6 md:px-6">
      <ConnectionBanner />
      <Show when={page.error()}>
        <Alert variant="destructive">
          <AlertTitle>The summary could not be loaded</AlertTitle>
          <AlertDescription>
            <p>{String(page.error())}</p>
            <Button variant="outline" size="sm" class="mt-2" onClick={() => page.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </Show>
      <Switch>
        <Match when={page.data()?.summary}>
          {(summary) => (
            <Summary summary={summary()} epic={(page.data() as Page).detail.state.epic} />
          )}
        </Match>
        <Match when={page.data()}>{(data) => <Unpublished detail={data().detail} />}</Match>
        <Match when={!page.error()}>
          <Loading />
        </Match>
      </Switch>
    </div>
  );
}

function Loading() {
  return (
    <div class="space-y-6" aria-busy="true" aria-label="Loading the summary">
      <Skeleton class="h-56 w-full rounded-2xl" />
      <div class="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <For each={[0, 1, 2, 3]}>{() => <Skeleton class="h-24 rounded-xl" />}</For>
      </div>
      <Skeleton class="h-64 w-full rounded-xl" />
    </div>
  );
}

function Unpublished(props: { detail: EpicDetail }) {
  const epic = () => props.detail.state.epic;
  const progress = () =>
    epicProgress(toListItem(props.detail.state, props.detail.hazards, false).nodes);
  return (
    <section
      aria-labelledby="unpublished-title"
      class="rise mx-auto mt-6 max-w-2xl rounded-2xl border border-border bg-card p-6 text-card-foreground shadow-sm md:p-8"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <Pill look={EPIC_STATUS_LOOKS[epic().status]} />
        <ProvenanceBadge provenance={epic().provenance} />
      </div>
      <h1 class="mt-3 text-2xl font-semibold tracking-tight text-balance">{epic().title}</h1>
      <p class="mt-1 text-sm text-muted-foreground">
        {epic().repo} · Phase {epic().phase}
      </p>
      <ProgressLine progress={progress()} class="mt-5" />
      <div class="mt-6 flex gap-3 rounded-xl border border-dashed border-border bg-background/60 p-4">
        <FileClock class="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div class="space-y-1 text-sm">
          <h2 id="unpublished-title" class="font-semibold">
            Executive summary not published yet
          </h2>
          <p class="text-muted-foreground">
            The coordinator writes it when the epic closes. It then appears here by itself.
          </p>
        </div>
      </div>
      <div class="mt-5">
        <AppLink
          href={epicPath(props.detail.state.epic_id, "canvas")}
          class={buttonVariants({ class: "press max-md:h-11 max-md:w-full" })}
        >
          Follow it on the canvas
        </AppLink>
      </div>
    </section>
  );
}

function Summary(props: { summary: ExecutiveSummary; epic: EpicState["epic"] }) {
  return (
    <>
      <Hero summary={props.summary} epic={props.epic} />
      <Section title="Key figures" empty={props.summary.kpis.length === 0}>
        <ul class="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <For each={props.summary.kpis}>{(kpi, index) => <Kpi kpi={kpi} index={index()} />}</For>
        </ul>
      </Section>
      <Deltas deltas={props.summary.deltas} />
      <MergedPrs prs={props.summary.merged_prs} provenance={props.summary.provenance} />
      <Showcase summary={props.summary} />
      <div class="grid items-start gap-8 lg:grid-cols-2">
        <Section title="Breakthroughs" empty={props.summary.breakthroughs.length === 0}>
          <ul class="space-y-3">
            <For each={props.summary.breakthroughs}>
              {({ title, body }) => (
                <li class="flex gap-3 rounded-xl border border-border bg-card p-4 shadow-sm">
                  <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                    <Lightbulb class="size-4" aria-hidden="true" />
                  </span>
                  <div class="min-w-0">
                    <h3 class="text-sm leading-6 font-semibold">{title}</h3>
                    <p class="text-sm break-words whitespace-pre-line text-muted-foreground">
                      <Linked text={body} />
                    </p>
                  </div>
                </li>
              )}
            </For>
          </ul>
        </Section>
        <Section title="Live health checks" empty={props.summary.health.length === 0}>
          <ul class="divide-y divide-border rounded-xl border border-border bg-card shadow-sm">
            <For each={props.summary.health}>{(check) => <Health check={check} />}</For>
          </ul>
        </Section>
      </div>
      <Section title="Owner notes" empty={props.summary.owner_notes.length === 0}>
        <ul class="space-y-2.5 rounded-xl border border-border bg-card p-4 text-sm shadow-sm">
          <For each={props.summary.owner_notes}>
            {(note) => (
              <li class="flex gap-2.5">
                <NotebookPen
                  class="mt-0.5 size-4 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span class="min-w-0 break-words whitespace-pre-line">
                  <Linked text={note} />
                </span>
              </li>
            )}
          </For>
        </ul>
      </Section>
    </>
  );
}

function Hero(props: { summary: ExecutiveSummary; epic: EpicState["epic"] }) {
  // A summary that was published before the epic closed cannot know when that happened.
  const closedAt = () => props.summary.closed_at ?? props.epic.closed_at;
  const isOver = () => props.epic.status === "closed" || props.epic.status === "failed";
  const finalSha = () => props.summary.final_sha ?? props.epic.final_sha;
  const safetyTag = () => props.summary.safety_tag ?? props.epic.safety_tag;
  return (
    <header
      data-status={props.summary.status}
      class="summary-hero rise overflow-hidden rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-sm md:p-8"
    >
      <div class="flex flex-wrap items-center gap-1.5">
        <Pill look={SUMMARY_STATUS_LOOKS[props.summary.status]} />
        <ProvenanceBadge provenance={props.summary.provenance} />
      </div>
      <h1 class="mt-3 text-3xl font-semibold tracking-tight text-balance md:text-4xl">
        {props.summary.title}
      </h1>
      <p class="mt-3 max-w-3xl text-base text-pretty whitespace-pre-line text-muted-foreground md:text-lg">
        {props.summary.pitch}
      </p>
      <dl class="mt-6 grid gap-x-8 gap-y-4 border-t border-border/70 pt-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <Fact icon={FolderGit2} label={props.summary.repos.length === 1 ? "Repo" : "Repos"}>
          <Show when={props.summary.repos.length > 0} fallback="Not recorded">
            {props.summary.repos.join(", ")}
          </Show>
        </Fact>
        <Fact icon={Tag} label="Safety tag">
          <Show when={safetyTag()} fallback="Not recorded">
            {(tag) => <code class="font-mono text-[13px]">{tag()}</code>}
          </Show>
        </Fact>
        <Fact icon={GitCommitHorizontal} label="Final commit">
          <Show when={finalSha()} fallback="Not recorded">
            {(sha) => (
              <code class="font-mono text-[13px]" title={sha()}>
                {shortSha(sha())}
              </code>
            )}
          </Show>
        </Fact>
        <Fact icon={CalendarCheck} label="Closed">
          <Show when={closedAt()} fallback={isOver() ? "Not recorded" : "Not closed yet"}>
            {(ts) => (
              <time dateTime={ts()} title={ts()}>
                {formatDay(ts())}, {formatClock(ts())}
              </time>
            )}
          </Show>
        </Fact>
      </dl>
    </header>
  );
}

function Fact(props: ParentProps<{ icon: Icon; label: string }>): JSX.Element {
  return (
    <div class="min-w-0">
      <dt class="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Dynamic component={props.icon} class="size-3.5" aria-hidden="true" />
        {props.label}
      </dt>
      <dd class="mt-1 font-medium break-words">{props.children}</dd>
    </div>
  );
}

function Kpi(props: { kpi: SummaryKpi; index: number }) {
  const look = () => TONE_LOOKS[props.kpi.tone];
  return (
    <li
      data-tone={props.kpi.tone}
      style={{ "--i": props.index }}
      class={`rise flex flex-col justify-between gap-2 rounded-xl border border-t-2 border-border bg-card p-4 text-card-foreground shadow-sm ${look()?.edge ?? ""}`}
    >
      <div class="flex flex-wrap items-start justify-between gap-1.5">
        <span class="text-sm text-muted-foreground">{props.kpi.label}</span>
        <Show when={look()}>{(tone) => <Pill look={tone()} />}</Show>
      </div>
      <p class="text-2xl font-semibold tracking-tight break-words">
        {props.kpi.value}
        <Show when={props.kpi.unit}>
          {(unit) => <span class="ml-1 text-sm font-medium text-muted-foreground">{unit()}</span>}
        </Show>
      </p>
    </li>
  );
}

function Health(props: { check: SummaryHealth }) {
  return (
    <li class="flex items-center justify-between gap-3 px-4 py-3">
      <div class="min-w-0 text-sm">
        <ExternalLink href={props.check.url ?? undefined} class="max-w-full font-medium">
          {props.check.service}
        </ExternalLink>
        <p class="text-xs text-muted-foreground">
          <Show
            when={props.check.checked_at}
            fallback={props.check.status === "unknown" ? "Not checked" : "Time not recorded"}
          >
            {(ts) => (
              <time dateTime={ts()} title={ts()}>
                Checked {formatDay(ts())}, {formatClock(ts())}
              </time>
            )}
          </Show>
        </p>
      </div>
      <Pill look={HEALTH_LOOKS[props.check.status]} />
    </li>
  );
}
