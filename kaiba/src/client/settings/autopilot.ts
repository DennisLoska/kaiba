import type { AutopilotAction, AutopilotSettings, AutopilotView } from "../../shared/autopilot.ts";
import { ApiError } from "../lib/api.ts";
import { isRecord } from "../lib/util.ts";

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

async function ask(fetcher: Fetcher, path: string, init: RequestInit = {}): Promise<AutopilotView> {
  const response = await fetcher(path, { ...init, signal: AbortSignal.timeout(30_000) });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error = isRecord(body) && typeof body.error === "string" ? body.error : undefined;
    throw new ApiError(response.status, error ?? `Kaiba answered with status ${response.status}`);
  }
  return body as AutopilotView;
}

/** Null for somebody who may not see it. */
export async function loadAutopilot(fetcher: Fetcher = fetch): Promise<AutopilotView | null> {
  try {
    return await ask(fetcher, "/api/autopilot");
  } catch (error) {
    if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return null;
    throw error;
  }
}

export type Change = (now: AutopilotSettings) => Partial<AutopilotSettings>;

/**
 * Changes some settings. `change` gets those that the server has now, as what an open page knows can be
 * old. Only what it returns is sent, so nothing turns on again that was turned off meanwhile.
 */
export async function changeAutopilot(change: Change, fetcher: Fetcher = fetch): Promise<AutopilotView> {
  const { settings } = await ask(fetcher, "/api/autopilot");
  return ask(fetcher, "/api/autopilot/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change(settings)),
  });
}

/**
 * The requests of one page. Changes run one after the other in the order of the clicks, and a load that
 * was on its way during a change gives the answer to that change, as its own can be from before.
 */
export function createAutopilotClient(fetcher: Fetcher = fetch) {
  let queue: Promise<unknown> = Promise.resolve();
  let changes = 0;
  let latest: AutopilotView | null = null;
  return {
    async load(): Promise<AutopilotView | null> {
      const before = changes;
      const view = await loadAutopilot(fetcher);
      return view && changes !== before && latest ? latest : view;
    },
    change(change: Change): Promise<AutopilotView> {
      const answer = queue.then(async () => {
        latest = await changeAutopilot(change, fetcher);
        changes += 1;
        return latest;
      });
      queue = answer.catch(() => {});
      return answer;
    },
  };
}

/** What an action did, in words. */
export function actionTitle({ kind, step, node }: AutopilotAction): string {
  const agent = node ?? "the coordinator";
  switch (kind) {
    case "alert":
      return `Needs you: ${agent}`;
    case "answer":
      return `Answered the question of ${agent}`;
    case "resume":
      return `Resumed ${agent}`;
    case "switch_model":
      return `Gave ${agent} another model`;
    case "message":
      return `Message ${step} about ${agent}`;
  }
}

const STATUS_WORDS = { claimed: "Sending", sent: "Sent", failed: "Failed", dry_run: "Dry run" } as const;
export const actionStatus = ({ kind, status }: AutopilotAction): string =>
  kind === "alert" && status === "sent" ? "Alert" : STATUS_WORDS[status];
