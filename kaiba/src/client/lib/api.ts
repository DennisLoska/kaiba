import {
  type EpicDetail,
  type EpicEvent,
  type EpicListResponse,
  type EventPage,
  type ExecutiveSummary,
  MAX_EVENT_PAGE,
  type WorldSnapshot,
} from "../../shared/contracts.ts";
import { isRecord } from "./util.ts";

export class ApiError extends Error {
  override name = "ApiError";
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export type Api = ReturnType<typeof createApi>;

// A request that hangs would block every later one of the same createLiveQuery.
const fetchInTime = (url: string) => fetch(url, { signal: AbortSignal.timeout(30_000) });

export function createApi(fetcher: (url: string) => Promise<Response> = fetchInTime) {
  async function get<T>(path: string): Promise<T> {
    const response = await fetcher(path);
    if (!response.ok) throw new ApiError(response.status, await errorMessage(response));
    return (await response.json()) as T;
  }

  const epicUrl = (epicId: string) => `/api/epics/${encodeURIComponent(epicId)}`;
  const events = (epicId: string, after = 0, limit = MAX_EVENT_PAGE) =>
    get<EventPage>(`${epicUrl(epicId)}/events?after=${after}&limit=${limit}`);

  return {
    epics: () => get<EpicListResponse>("/api/epics"),
    epic: (epicId: string) => get<EpicDetail>(epicUrl(epicId)),
    events,
    /** Every event after `after`, over as many pages as it takes. */
    async allEvents(epicId: string, after = 0): Promise<EpicEvent[]> {
      const all: EpicEvent[] = [];
      for (let next: number | undefined = after; next !== undefined; ) {
        const page: EventPage = await events(epicId, next);
        all.push(...page.events);
        next = page.has_more ? page.events.at(-1)?.seq : undefined;
      }
      return all;
    },
    /** Rejects with an ApiError of status 404 when the epic has no summary. */
    summary: (epicId: string) => get<ExecutiveSummary>(`${epicUrl(epicId)}/summary`),
    assetUrl: (epicId: string, name: string) =>
      `${epicUrl(epicId)}/assets/${encodeURIComponent(name)}`,
    world: () => get<WorldSnapshot>("/api/world"),
  };
}

export const api = createApi();

async function errorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  const message = isRecord(body) ? body.error : undefined;
  return typeof message === "string" ? message : `Kaiba answered with status ${response.status}`;
}
