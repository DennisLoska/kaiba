import {
  type Accessor,
  createComputed,
  createContext,
  createEffect,
  createSignal,
  on,
  onCleanup,
  type ParentProps,
  useContext,
} from "solid-js";
import { createStore, reconcile } from "solid-js/store";
import type { WorldSnapshot } from "../../shared/contracts.ts";
import { oneAtATime } from "./one-at-a-time.ts";
import { watchReturn } from "./refresh.ts";
import { openStream, type StreamMessage, type StreamStatus, watchLoss } from "./stream.ts";

/** A snapshot goes out of date while nothing new arrives, so it needs the time it was received. */
export interface ReceivedWorld {
  snapshot: WorldSnapshot;
  /** On the clock of this browser. */
  receivedAt: number;
}

export interface Live {
  status: Accessor<StreamStatus>;
  /** When the connection was lost, on the clock of this browser. `undefined` while there is one. */
  lostAt: Accessor<number | undefined>;
  /** Whether there has been no connection for `LOST_AFTER_MS`, also when there never was one. */
  lost: Accessor<boolean>;
  /** The latest snapshot of the stream, `undefined` until the first one. */
  world: Accessor<ReceivedWorld | undefined>;
  /** Calls `listener` for every message until the calling component is gone. */
  listen: (listener: (message: StreamMessage) => void) => void;
  /** When the last answer of a query arrived, on the clock of this browser. */
  updatedAt: Accessor<number | undefined>;
  /** Loads every query of the page again. Settles when all of them have an answer, also a bad one. */
  refetchAll: () => Promise<void>;
  /** For `createLiveQuery`: adds its `refetch` until the calling component is gone. */
  addQuery: (refetch: () => Promise<void>) => void;
  noteUpdate: () => void;
}

const LiveContext = createContext<Live>();

/** Holds the one stream of the page. Browsers allow only six connections per host over HTTP/1.1. */
export function LiveProvider(props: ParentProps) {
  const [status, setStatus] = createSignal<StreamStatus>("connecting");
  const [world, setWorld] = createSignal<ReceivedWorld>();
  const [lostAt, setLostAt] = createSignal<number>();
  const [lost, setLost] = createSignal(false);
  const loss = watchLoss(setLost);
  onCleanup(loss.stop);
  const listeners = new Set<(message: StreamMessage) => void>();

  const close = openStream({
    onStatus(next) {
      setLostAt(next === "reconnecting" ? Date.now() : undefined);
      setStatus(next);
      loss.onStatus(next);
    },
    onMessage(message) {
      if (message.type === "world") {
        const snapshot = message.data;
        // The server may send the same snapshot again. It is as old as it was the first time.
        setWorld((last) =>
          last?.snapshot.ts === snapshot.ts ? last : { snapshot, receivedAt: Date.now() },
        );
      }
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

  const [updatedAt, setUpdatedAt] = createSignal<number>();
  const queries = new Set<() => Promise<void>>();
  const refetchAll = async () => void (await Promise.all([...queries].map((refetch) => refetch())));
  onCleanup(watchReturn(window, document, () => void refetchAll()));

  const live: Live = {
    status,
    lostAt,
    lost,
    world,
    listen(listener) {
      listeners.add(listener);
      onCleanup(() => listeners.delete(listener));
    },
    updatedAt,
    refetchAll,
    addQuery(refetch) {
      queries.add(refetch);
      onCleanup(() => queries.delete(refetch));
    },
    noteUpdate: () => setUpdatedAt(Date.now()),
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
 * Loads over REST now, each time the stream opens, when the user comes back to the page or asks for it, and
 * after every message that `concerns` accepts.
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
      live.noteUpdate();
    } catch (reason) {
      setError(reason);
    }
  });

  void refetch();
  live.addQuery(refetch);
  // Whatever happened while the stream was down is only in the answer of a new request.
  createEffect(
    on(
      live.status,
      (status) => {
        if (status === "live") void refetch();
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

/** Keeps existing row objects by `key` when a new array arrives, so Solid keeps DOM and focus. */
export function createReconciledList<T extends object, K extends keyof T & string>(
  source: Accessor<readonly T[] | undefined>,
  key: K,
): Accessor<readonly T[]> {
  const [store, setStore] = createStore<{ items: T[] }>({ items: [] });
  createComputed(() => {
    const next = source();
    if (next) setStore("items", reconcile([...next], { key }));
  });
  return () => store.items;
}

/** For the `equals` of a memo that sorts: whether it is the same objects in the same order. */
export const sameItems = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);
