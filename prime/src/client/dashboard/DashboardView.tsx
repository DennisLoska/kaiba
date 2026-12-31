import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  EmptyState,
  PageHeader,
  Skeleton,
} from "@pelen/kit/ui";
import { For, Match, Switch } from "solid-js";
import { api } from "../lib/api.ts";
import { createLiveQuery } from "../lib/live.tsx";
import { AppLink } from "../lib/navigation.ts";
import { epicPath } from "../lib/route.ts";

/** A plain list of the epics until the dashboard is built. */
export default function DashboardView() {
  const list = createLiveQuery(api.epics, (message) => message.type !== "world");
  return (
    <div class="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 md:px-6">
      <PageHeader title="Epics" />
      <Switch fallback={<Skeleton class="h-20 w-full" />}>
        <Match when={list.data()?.epics.length === 0}>
          <EmptyState title="No epics yet" description="An epic appears here when it starts." />
        </Match>
        <Match when={list.data()}>
          {(data) => (
            <ul class="grid gap-3">
              <For each={data().epics}>
                {(epic) => (
                  <li class="rise">
                    <AppLink
                      href={epicPath(epic.epic_id, "canvas")}
                      class="press lift flex items-center justify-between gap-4 rounded-lg border border-border bg-card p-4 text-card-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span class="min-w-0">
                        <span class="block truncate font-medium">{epic.title}</span>
                        <span class="block truncate text-sm text-muted-foreground">
                          {epic.epic_id}
                        </span>
                      </span>
                      <Badge variant="outline">{epic.status}</Badge>
                    </AppLink>
                  </li>
                )}
              </For>
            </ul>
          )}
        </Match>
        <Match when={list.error()}>
          <Alert variant="destructive">
            <AlertTitle>The epics could not be loaded</AlertTitle>
            <AlertDescription>{String(list.error())}</AlertDescription>
          </Alert>
        </Match>
      </Switch>
    </div>
  );
}
