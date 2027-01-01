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

/**
 * Changes some settings. The server takes only all of them, so this reads them first: what an open page
 * knows can be old, and it must not turn on what was turned off elsewhere.
 */
export async function changeAutopilot(
  change: (now: AutopilotSettings) => Partial<AutopilotSettings>,
  fetcher: Fetcher = fetch,
): Promise<AutopilotView> {
  const { settings } = await ask(fetcher, "/api/autopilot");
  return ask(fetcher, "/api/autopilot/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...settings, ...change(settings) }),
  });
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
