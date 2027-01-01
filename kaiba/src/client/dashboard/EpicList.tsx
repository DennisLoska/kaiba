import { Button, EmptyState, Skeleton } from "@pelen/kit/ui";
import Archive from "lucide-solid/icons/archive";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import Import from "lucide-solid/icons/import";
import Layers from "lucide-solid/icons/layers";
import Radio from "lucide-solid/icons/radio";
import SearchX from "lucide-solid/icons/search-x";
import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  Show,
  Switch,
} from "solid-js";
import { FilterChips } from "../FilterChips.tsx";
import type { Icon } from "../inspector/looks.tsx";
import { useEpics } from "../lib/epics.tsx";
import { LoadAlert, SearchField } from "../ui.tsx";
import { EpicCard } from "./EpicCard.tsx";
import { countByFilter, EPIC_FILTERS, type EpicFilter, matchesFilter, matchesSearch } from "./epics.ts";

const FILTER_LOOKS: Record<EpicFilter, { label: string; icon: Icon }> = {
  all: { label: "All", icon: Layers },
  active: { label: "Active", icon: Radio },
  closed: { label: "Closed", icon: Archive },
  imported: { label: "Imported", icon: Import },
};

// They outlive the view, so the way back from an epic leads to the same list.
const [filter, setFilter] = createSignal<EpicFilter>("all");
const [search, setSearch] = createSignal("");

export function EpicList() {
  const { query, epics, now } = useEpics();
  const counts = createMemo(() => countByFilter(epics()));
  const shown = createMemo(() =>
    epics().filter((epic) => matchesFilter(epic, filter()) && matchesSearch(epic, search())),
  );

  // A card that moves to another place loses the focus on the way, so it gets it back.
  let list: HTMLUListElement | undefined;
  let focused: Element | null = null;
  createComputed(
    on(shown, () => {
      focused = document.activeElement;
    }),
  );
  createEffect(
    on(shown, () => {
      if (focused === document.activeElement || !list?.contains(focused)) return;
      (focused as HTMLElement).focus({ preventScroll: true });
    }),
  );

  return (
    <section aria-label="Epics" class="min-w-0 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <FilterChips
          label="Filter epics"
          value={filter()}
          onChange={setFilter}
          chips={EPIC_FILTERS.map((value) => ({
            value,
            ...FILTER_LOOKS[value],
            count: query.data() ? counts()[value] : null,
          }))}
        />
        <SearchField
          label="Search epics"
          placeholder="Title, repo or ID"
          value={search()}
          onInput={setSearch}
          class="w-full sm:w-60"
          inputClass="max-md:h-11 max-md:text-base"
        />
      </div>

      <Show when={query.error()}>
        <LoadAlert
          title="The epics could not be loaded"
          error={query.error()}
          onRetry={query.refetch}
        />
      </Show>

      <Switch>
        <Match when={!query.data()}>
          <Show when={!query.error()}>
            <div
              class="grid gap-3 lg:grid-cols-2 xl:gap-4 2xl:grid-cols-3"
              aria-busy="true"
              aria-label="Loading the epics"
            >
              <For each={[0, 1, 2, 3]}>{() => <CardPlaceholder />}</For>
            </div>
          </Show>
        </Match>
        <Match when={epics().length === 0}>
          <EmptyState
            class="rise"
            icon={<CircleDashed class="size-6" />}
            title="No epics yet"
            description="Ask an agent to “use Kaiba” for a goal that needs several pull requests. Its epic appears here by itself."
          />
        </Match>
        <Match when={shown().length === 0}>
          <EmptyState
            class="rise"
            icon={<SearchX class="size-6" />}
            title="No epic matches"
            description="Another filter or fewer words may find it."
            action={
              <Button
                variant="outline"
                onClick={() => {
                  setFilter("all");
                  setSearch("");
                }}
              >
                Show all epics
              </Button>
            }
          />
        </Match>
        <Match when={true}>
          <ul ref={list} class="grid gap-3 lg:grid-cols-2 xl:gap-4 2xl:grid-cols-3">
            <For each={shown()}>
              {(epic, index) => <EpicCard epic={epic} index={index()} now={now()} />}
            </For>
          </ul>
        </Match>
      </Switch>
    </section>
  );
}

/** As large as a card, with its lines in the same places. */
const CardPlaceholder = () => (
  <div class="flex h-[12.125rem] flex-col rounded-xl border border-border bg-card p-4 shadow-sm max-md:h-[14.625rem]">
    <Skeleton class="h-5.5 w-24 rounded-full" />
    <Skeleton class="mt-3 h-5 w-3/5" />
    <Skeleton class="mt-2 h-3 w-4/5" />
    <Skeleton class="mt-4 h-2 w-full rounded-full" />
    <Skeleton class="mt-3 h-3 w-2/5" />
    <Skeleton class="mt-auto h-4 w-1/3" />
  </div>
);
