import { type Accessor, createEffect, createMemo, createSignal } from "solid-js";
import type { Hazard, WorldSnapshot } from "../../shared/contracts.ts";
import type { Store } from "../canvas/storage.ts";
import { type Alert, epicAlerts, hostAlerts, sortAlerts } from "./alerts.ts";
import { announcement, type Heard, hear, NOTHING_HEARD } from "./announce.ts";
import {
  type Dismissals,
  isDismissed,
  knownIds,
  loadDismissals,
  pruneDismissals,
  saveDismissals,
} from "./dismissals.ts";

export interface Alerts {
  /** Without the dismissed ones, the most important first. */
  shown: Accessor<readonly Alert[]>;
  /** What a live region says. */
  message: Accessor<string>;
  dismiss: (alert: Alert) => void;
}

/** The troubles of one epic and of the host, and which of them the user has dismissed. */
export function createAlerts(options: {
  epicId: string;
  store: Store | undefined;
  /** At the moment that the page shows. */
  hazards: Accessor<readonly Hazard[]>;
  /** False while the page shows the past. */
  live: Accessor<boolean>;
  world: Accessor<WorldSnapshot | undefined>;
  /** The time of the server. */
  now: Accessor<number>;
}): Alerts {
  const isKnown = createMemo(() =>
    knownIds({ epicId: options.epicId, live: options.live(), world: options.world() }),
  );
  const ofEpic = createMemo(() => epicAlerts(options.epicId, options.hazards()));
  const ofHost = createMemo(
    (before: { raised: readonly Alert[]; standing: readonly Alert[] }) => {
      const world = options.world();
      if (!world) return before;
      const raised = hostAlerts(world, options.now(), before.standing);
      // One that is unknown for a moment did not end.
      const unknown = before.standing.filter(({ id }) => !isKnown()(id));
      return { raised, standing: [...raised, ...unknown] };
    },
    { raised: [], standing: [] },
  );
  const present = createMemo(() => sortAlerts([...ofEpic(), ...ofHost().raised]));

  const [dismissals, setDismissals] = createSignal(loadDismissals(options.store));
  /** Other tabs write too, so theirs are read again first. Without a storage, only ours are left. */
  const update = (change: (all: Dismissals) => Dismissals) => {
    const next = change({ ...dismissals(), ...loadDismissals(options.store) });
    saveDismissals(options.store, next);
    setDismissals(next);
  };
  createEffect(() => {
    const prune = (all: Dismissals) => pruneDismissals(all, present(), isKnown());
    if (prune(dismissals()) !== dismissals()) update(prune);
  });

  const [message, setMessage] = createSignal("");
  let heard: Heard = NOTHING_HEARD;
  createEffect(() => {
    // Whatever appears during a replay is announced when the page is live again.
    if (!options.live()) return;
    const sources = options.world() ? (["epic", "host"] as const) : (["epic"] as const);
    const news = hear(heard, present(), sources, isKnown());
    heard = news.heard;
    const fresh = news.fresh.filter((alert) => !isDismissed(dismissals(), alert));
    // Empty in between, or the same alert would not be read out a second time.
    if (fresh.length > 0 || news.isAnyGone) setMessage(announcement(fresh));
  });

  return {
    shown: createMemo(() => present().filter((alert) => !isDismissed(dismissals(), alert))),
    message,
    dismiss: ({ id, signature }) => update((all) => ({ ...all, [id]: signature })),
  };
}
