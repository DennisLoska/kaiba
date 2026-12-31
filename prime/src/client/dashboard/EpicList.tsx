import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  EmptyState,
  Input,
  Skeleton,
} from "@pelen/kit/ui";
import Archive from "lucide-solid/icons/archive";
import CircleDashed from "lucide-solid/icons/circle-dashed";
import Import from "lucide-solid/icons/import";
import Layers from "lucide-solid/icons/layers";
import Radio from "lucide-solid/icons/radio";
import Search from "lucide-solid/icons/search";
import SearchX from "lucide-solid/icons/search-x";
import { createComputed, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { EpicListItem, EpicListResponse } from "../../shared/contracts.ts";
import { FilterChips } from "../FilterChips.tsx";
import type { Icon } from "../inspector/looks.tsx";
import type { LiveQuery } from "../lib/live.tsx";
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
  const [store, setStore] = createStore<{ epics: EpicListItem[] }>({ epics: [] });
  createComputed(() => {
    const data = props.list.data();
    if (data) setStore("epics", reconcile(data.epics, { key: "epic_id" }));
  });
  const counts = createMemo(() => countByFilter(store.epics));
  const shown = createMemo(() =>
    store.epics.filter((epic) => matchesFilter(epic, filter()) && matchesSearch(epic, search())),
  );

  return (
    <section aria-label="Epics" class="space-y-3">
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
        <div class="relative w-full sm:w-60">
          <Search
            class="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          {/* iOS zooms into a field with text below 16px. */}
          <Input
            type="search"
            aria-label="Search epics"
            placeholder="Title, repo or ID"
            value={search()}
            onInput={(event) => setSearch(event.currentTarget.value)}
            class="pl-8 max-md:h-11 max-md:text-base"
          />
        </div>
      </div>

      <Show when={props.list.error()}>
        <Alert variant="destructive">
          <AlertTitle>The epics could not be loaded</AlertTitle>
          <AlertDescription>
            <p>{String(props.list.error())}</p>
            <Button variant="outline" size="sm" class="mt-2" onClick={() => props.list.refetch()}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      </Show>

      <Switch>
        <Match when={!props.list.data()}>
          <Show when={!props.list.error()}>
            <div class="space-y-3" aria-busy="true" aria-label="Loading the epics">
              <For each={[0, 1, 2]}>{() => <Skeleton class="h-40 w-full rounded-xl" />}</For>
            </div>
          </Show>
        </Match>
        <Match when={store.epics.length === 0}>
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
