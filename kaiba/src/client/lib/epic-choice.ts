import type { EpicListItem } from "../../shared/contracts.ts";
import { matchesFilter } from "../dashboard/epics.ts";

export interface EpicGroups {
  /** The one that began last first. An epic keeps its place while it moves on, so nobody misses a row. */
  inProgress: EpicListItem[];
  /** The one that ended last first. */
  done: EpicListItem[];
}

export function groupEpics(epics: readonly EpicListItem[]): EpicGroups {
  const latest = (time: (epic: EpicListItem) => string) => (a: EpicListItem, b: EpicListItem) =>
    Date.parse(time(b)) - Date.parse(time(a)) || a.epic_id.localeCompare(b.epic_id, "en", { numeric: true });
  const isDone = (epic: EpicListItem) => matchesFilter(epic, "closed");
  return {
    inProgress: epics
      .filter((epic) => !isDone(epic))
      .sort(latest(({ started_at, updated_at }) => started_at ?? updated_at)),
    done: epics.filter(isDone).sort(latest(({ closed_at, updated_at }) => closed_at ?? updated_at)),
  };
}

/** The epic that the Kaiba page shows. */
export function selectedEpic({
  inAddress,
  last,
  epics,
}: {
  /** The list may not know it yet, or not any more. */
  inAddress: string | undefined;
  /** The one that was visited last, also before a reload. */
  last: string | undefined;
  epics: readonly EpicListItem[];
}): string | undefined {
  if (inAddress !== undefined) return inAddress;
  if (epics.some(({ epic_id }) => epic_id === last)) return last;
  const { inProgress, done } = groupEpics(epics);
  const choices = inProgress.length > 0 ? inProgress : done;
  return choices.toSorted((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))[0]?.epic_id;
}
