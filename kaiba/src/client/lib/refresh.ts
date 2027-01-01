/** Coming back fires several events at once, and some programs take the focus for a moment all the time. */
const MIN_GAP_MS = 5_000;
/** The server reads everything again before it answers, GitHub included. */
const ASK_TIMEOUT_MS = 60_000;

type Target = Pick<Window, "addEventListener" | "removeEventListener">;
type Page = Pick<Document, "addEventListener" | "removeEventListener" | "visibilityState">;

/**
 * Calls `onReturn` when the user comes back to the page, or the network to the computer. A browser slows a
 * hidden page down and may stop its stream, so what it shows then can be old. Returns how to stop.
 */
export function watchReturn(window: Target, document: Page, onReturn: () => void, now = Date.now): () => void {
  let last = Number.NEGATIVE_INFINITY;
  const go = () => {
    last = now();
    onReturn();
  };
  const onSight = () => {
    if (document.visibilityState === "visible" && now() - last >= MIN_GAP_MS) go();
  };
  window.addEventListener("focus", onSight);
  document.addEventListener("visibilitychange", onSight);
  // Whatever failed without a network is worth another try at once.
  window.addEventListener("online", go);
  return () => {
    window.removeEventListener("focus", onSight);
    document.removeEventListener("visibilitychange", onSight);
    window.removeEventListener("online", go);
  };
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Asks the server to read everything again, and then loads the page again. When the server cannot do that,
 * what it knows is still worth loading, so this never rejects.
 */
export async function refreshAll(
  refetchAll: () => Promise<void>,
  fetcher: Fetcher = (url, init) => fetch(url, init),
): Promise<void> {
  try {
    await fetcher("/api/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
  } catch {
    // The queries say on their own when there is no server at all.
  }
  await refetchAll();
}

/** `just now`, `12 s ago`, `5 min ago` or `3 h ago`, for the small text next to the button. */
export function updatedAgo(at: number, now: number): string {
  const seconds = Math.floor((now - at) / 1000);
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min ago` : `${Math.floor(minutes / 60)} h ago`;
}
