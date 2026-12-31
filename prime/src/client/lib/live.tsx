import {
  type Accessor,
  createContext,
  createEffect,
  createSignal,
  on,
  onCleanup,
  type ParentProps,
  useContext,
} from "solid-js";
import type { WorldSnapshot } from "../../shared/contracts.ts";
import { oneAtATime } from "./one-at-a-time.ts";
import { openStream, type StreamMessage, type StreamStatus } from "./stream.ts";

export interface Live {
  status: Accessor<StreamStatus>;
  /** The latest snapshot of the stream, `undefined` until the first one. */
  world: Accessor<WorldSnapshot | undefined>;
  /** Calls `listener` for every message until the calling component is gone. */
  listen: (listener: (message: StreamMessage) => void) => void;
}

const LiveContext = createContext<Live>();

/** Holds the one stream of the page. Browsers allow only six connections per host over HTTP/1.1. */
export function LiveProvider(props: ParentProps) {
  const [status, setStatus] = createSignal<StreamStatus>("connecting");
  const [world, setWorld] = createSignal<WorldSnapshot>();
  const listeners = new Set<(message: StreamMessage) => void>();

  const close = openStream({
    onStatus: setStatus,
    onMessage(message) {
      if (message.type === "world") setWorld(message.data);
      for (const listener of listeners) {
        try {
          listener(message);
        } catch (error) {
          // One broken view must not stop the others, or the stream.
          console.error(error);
        }
      }
    },
  });
  onCleanup(close);

  const live: Live = {
    status,
    world,
    listen(listener) {
      listeners.add(listener);
      onCleanup(() => listeners.delete(listener));
    },
  };
  return <LiveContext.Provider value={live}>{props.children}</LiveContext.Provider>;
}

export function useLive(): Live {
  const live = useContext(LiveContext);
  if (!live) throw new Error("useLive needs a LiveProvider");
  return live;
}

export interface LiveQuery<T> {
  /** The latest answer. It stays while a newer one loads, and when loading fails. */
  data: Accessor<T | undefined>;
  /** Why the latest attempt failed, `undefined` after a success. */
  error: Accessor<unknown>;
  refetch: () => void;
}

/**
 * Loads over REST now, each time the stream opens, and after every message that `concerns` accepts.
 * Messages that arrive close together cause one request.
 */
export function createLiveQuery<T>(
  load: () => Promise<T>,
  concerns: (message: StreamMessage) => boolean,
): LiveQuery<T> {
  const live = useLive();
  const [data, setData] = createSignal<T>();
  const [error, setError] = createSignal<unknown>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  // One request at a time, so an older answer never replaces a newer one, and a steady flow of
  // messages cannot keep every answer from being shown.
  const refetch = oneAtATime(async () => {
    clearTimeout(timer);
    timer = undefined;
    // A run that was queued before the view closed.
    if (disposed) return;
    try {
      const result = await load();
      setData(() => result);
      setError(undefined);
    } catch (reason) {
      setError(reason);
    }
  });

  refetch();
  // Whatever happened while the stream was down is only in the answer of a new request.
  createEffect(
    on(
      live.status,
      (status) => {
        if (status === "live") refetch();
      },
      { defer: true },
    ),
  );
  live.listen((message) => {
    if (concerns(message)) timer ??= setTimeout(refetch, 100);
  });
  onCleanup(() => {
    disposed = true;
    clearTimeout(timer);
  });

  return { data, error, refetch };
}

/** A `concerns` for everything about one epic. */
export function aboutEpic(epicId: string): (message: StreamMessage) => boolean {
  return (message) => message.type !== "world" && message.data.epic_id === epicId;
}
