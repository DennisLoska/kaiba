import { createSignal } from "solid-js";
import type { AccessResponse } from "../../shared/contracts.ts";
import { isRecord } from "../lib/util.ts";

/** Whether this browser may write to agents, `undefined` until Kaiba has said so. */
const [access, setAccess] = createSignal<Pick<AccessResponse, "can_write" | "reason">>();
let loading: Promise<void> | undefined;

/** Asks again, such as after somebody was added to the list. It never rejects. */
export function checkAccess(): Promise<void> {
  loading ??= (async () => {
    const response = await fetch("/api/access", { signal: AbortSignal.timeout(30_000) });
    const body: unknown = await response.json();
    if (!response.ok || !isRecord(body) || typeof body.can_write !== "boolean") return;
    setAccess({ can_write: body.can_write, reason: typeof body.reason === "string" ? body.reason : null });
  })()
    // Nobody knows, so the server decides when something is sent.
    .catch(() => {})
    .finally(() => {
      loading = undefined;
    });
  return loading;
}

export { access as writeAccess };
