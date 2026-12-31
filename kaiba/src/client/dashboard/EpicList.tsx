import { Button, EmptyState, Skeleton } from "@pelen/kit/ui";
import Archive from "lucide-solid/icons/archive";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import Import from "lucide-solid/icons/import";
import Layers from "lucide-solid/icons/layers";
import Radio from "lucide-solid/icons/radio";
import SearchX from "lucide-solid/icons/search-x";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import type { EpicListResponse } from "../../shared/contracts.ts";
import { FilterChips } from "../FilterChips.tsx";
import type { Icon } from "../inspector/looks.tsx";
import { createReconciledList, type LiveQuery } from "../lib/live.tsx";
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

export function EpicList(props: { list: LiveQuery<EpicListResponse>; now: number }) {
  // Keeps the card of an epic when a new answer arrives, instead of drawing the list again.
  const epics = createReconciledList(() => props.list.data()?.epics, "epic_id");
  const counts = createMemo(() => countByFilter(epics()));
  const shown = createMemo(() =>
    epics().filter((epic) => matchesFilter(epic, filter()) && matchesSearch(epic, search())),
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
            count: props.list.data() ? counts()[value] : undefined,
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

      <Show when={props.list.error()}>
        <LoadAlert
          title="The epics could not be loaded"
          error={props.list.error()}
          onRetry={props.list.refetch}
        />
      </Show>

      <Switch>
        <Match when={!props.list.data()}>
          <Show when={!props.list.error()}>
            <div class="space-y-3" aria-busy="true" aria-label="Loading the epics">
              <For each={[0, 1, 2]}>{() => <Skeleton class="h-40 w-full rounded-xl" />}</For>
            </div>
          </Show>
        </Match>
        <Match when={epics().length === 0}>
          <EmptyState
            class="rise"
            icon={<CircleDashed class="size-6" />}
            title="No epics yet"
            description="An epic appears here by itself when it starts."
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
          <ul class="grid gap-3">
            <For each={shown()}>
              {(epic, index) => <EpicCard epic={epic} index={index()} now={props.now} />}
            </For>
          </ul>
        </Match>
      </Switch>
    </section>
  );
}
