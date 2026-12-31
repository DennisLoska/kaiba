import { type Accessor, createMemo, createSignal, onCleanup } from "solid-js";
import type { WorldSnapshot } from "../../shared/contracts.ts";

/** The time of this browser, once per second. */
export function createClock(): Accessor<number> {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(timer));
  return now;
}

/** The time of the server, so a browser with a wrong clock still counts a lease down correctly. */
export function createServerClock(
  world: Accessor<WorldSnapshot | undefined>,
  now: Accessor<number>,
): Accessor<number> {
  const start = createMemo(() => {
    const snapshot = world();
    const received = Date.now();
    return { received, ts: snapshot ? Date.parse(snapshot.ts) : received };
  });
  return () => start().ts + Math.max(0, now() - start().received);
}
