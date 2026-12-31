import { Alert, AlertDescription, AlertTitle, EmptyState, PageHeader, Skeleton } from "@pelen/kit/ui";
import { Match, Switch } from "solid-js";
import { api } from "./lib/api.ts";
import { aboutEpic, createLiveQuery } from "./lib/live.tsx";

/** Stands in for the views of an epic until they are built. */
export function EpicPlaceholder(props: { epicId: string; view: string }) {
  const epic = createLiveQuery(() => api.epic(props.epicId), aboutEpic(props.epicId));
  return (
    <div class="mx-auto w-full max-w-6xl space-y-6 overflow-y-auto px-4 py-6 md:px-6">
      <Switch fallback={<Skeleton class="h-16 w-full" />}>
        <Match when={epic.data()}>
          {(detail) => (
            <>
              <PageHeader
                title={detail().state.epic.title}
                description={`${detail().state.epic.repo} · ${detail().state.epic.status}`}
              />
              <EmptyState title={`${props.view} is not built yet`} class="rise" />
            </>
          )}
        </Match>
        <Match when={epic.error()}>
          <Alert variant="destructive">
            <AlertTitle>This epic could not be loaded</AlertTitle>
            <AlertDescription>{String(epic.error())}</AlertDescription>
          </Alert>
        </Match>
      </Switch>
    </div>
  );
}
