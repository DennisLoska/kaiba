import { type Accessor, createMemo } from "solid-js";
import { createClock } from "../dashboard/clock.ts";
import { latestWorld, serverTime } from "../dashboard/world.ts";
import { api } from "../lib/api.ts";
import { createLiveQuery, type ReceivedWorld, useLive } from "../lib/live.tsx";

export interface World {
  /** `undefined` until the first snapshot. */
  latest: Accessor<ReceivedWorld | undefined>;
  /** The time of the server. */
  now: Accessor<number>;
}

/** The state of the host, from the stream and over REST, whichever is newer. */
export function createWorld(): World {
  const live = useLive();
  const loaded = createLiveQuery(
    async () => ({ snapshot: await api.world(), receivedAt: Date.now() }),
    () => false,
  );
  const latest = createMemo(() => latestWorld(live.world(), loaded.data()));
  const clock = createClock();
  const now = () => {
    const received = latest();
    return received ? serverTime(received, clock()) : clock();
  };
  return { latest, now };
}
