import { type Accessor, createEffect, createMemo, createSignal, on } from "solid-js";
import type { Hazard, WorldSnapshot } from "../../shared/contracts.ts";
import type { Blocker } from "../../shared/health.ts";
import type { NodeWait } from "../../shared/waits.ts";
import type { Store } from "../canvas/storage.ts";
import type { NameOf } from "../lib/waits.ts";
import { type Alert, epicAlerts, hostAlerts, questionAlerts, sortAlerts, waitAlerts } from "./alerts.ts";
import { announcement, type Heard, hear, NOTHING_HEARD } from "./announce.ts";
import {
  type Dismissals,
  isDismissed,
  knownIds,
  loadDismissals,
  openDismissals,
  pruneDismissals,
} from "./dismissals.ts";

/** A new object for each, because two in a row can have the same words. */
export interface News {
  text: string;
}

export interface Alerts {
  /** Without the dismissed ones, the most important first. */
  shown: Accessor<readonly Alert[]>;
  /** What a live region says. */
  message: Accessor<News | undefined>;
  dismiss: (alert: Alert) => void;
}

/** The troubles of one epic and of the host, and which of them the user has dismissed. */
export function createAlerts(options: {
  epicId: string;
  store: Store | undefined;
  /** At the moment that the page shows. */
  hazards: Accessor<readonly Hazard[]>;
  /** None while the page shows the past. */
  waits: Accessor<readonly NodeWait[]>;
  /** What stands in the way of the epic, and the thread of its coordinator. None in the past, too. */
  blockers: Accessor<readonly Blocker[]>;
  coordinatorUrl: Accessor<string | undefined>;
  /** False while the server does not know all of them. */
  waitsReady: Accessor<boolean>;
  /** False while the server has not read the threads, which have the questions. */
  threadsReady: Accessor<boolean>;
  nameOf: NameOf;
  /** False while the page shows the past. */
  live: Accessor<boolean>;
  world: Accessor<WorldSnapshot | undefined>;
  /** The time of the server. */
  now: Accessor<number>;
}): Alerts {
  const isKnown = createMemo(() =>
    knownIds({
      epicId: options.epicId,
      live: options.live(),
      waitsReady: options.waitsReady(),
      threadsReady: options.threadsReady(),
      world: options.world(),
    }),
  );
  const ofEpic = createMemo(() => epicAlerts(options.epicId, options.hazards()));
  const ofQuestions = createMemo(() =>
    questionAlerts(options.epicId, options.blockers(), options.nameOf, options.coordinatorUrl()),
  );
  const ofWaits = createMemo(() => {
    // The question of a node says the same as its wait, and more.
    const asking = new Set(ofQuestions().map(({ node }) => node));
    const waits = options.waits().filter(({ node }) => !asking.has(node));
    return waitAlerts(options.epicId, waits, options.nameOf, options.now());
  });
  const record = openDismissals(options.store);
  const [dismissals, setDismissals] = createSignal(loadDismissals(options.store));
  const update = (change: (all: Dismissals) => Dismissals) => setDismissals(record.update(change));
  const ofHost = createMemo(
    (before: { raised: readonly Alert[]; standing: readonly Alert[] }) => {
      const world = options.world();
      if (!world) return before;
      // Whatever was dismissed was raised, also before a reload or in another tab.
      const dismissed = Object.entries(dismissals()).map(([id, signature]) => ({ id, signature }));
      const raised = hostAlerts(world, options.now(), [...before.standing, ...dismissed]);
      // One that is unknown for a moment did not end.
      const unknown = before.standing.filter(({ id }) => !isKnown()(id));
      return { raised, standing: [...raised, ...unknown] };
    },
    { raised: [], standing: [] },
  );
  const present = createMemo(() => sortAlerts([...ofEpic(), ...ofQuestions(), ...ofWaits(), ...ofHost().raised]));

  // Only when something new is known. What another tab dismissed can be ahead of this one, so it
  // must not be judged by what this one knew before.
  createEffect(
    on([options.world, options.hazards, options.waits, options.blockers, options.waitsReady, options.threadsReady, options.live], () => {
      const before = dismissals();
      const left = pruneDismissals(before, present(), isKnown());
      if (left === before) return;
      const isOver = ([id, signature]: [string, string]) =>
        before[id] === signature && !Object.hasOwn(left, id);
      update((all) => Object.fromEntries(Object.entries(all).filter((entry) => !isOver(entry))));
    }),
  );

  const [message, setMessage] = createSignal<News>();
  let heard: Heard = NOTHING_HEARD;
  createEffect(() => {
    // Whatever appears during a replay is announced when the page is live again.
    if (!options.live()) return;
    const sources = options.world() ? (["epic", "host"] as const) : (["epic"] as const);
    const news = hear(heard, present(), sources, isKnown());
    heard = news.heard;
    const fresh = news.fresh.filter((alert) => !isDismissed(dismissals(), alert));
    if (fresh.length > 0) setMessage({ text: announcement(fresh) });
    else if (news.isAnyGone) setMessage(undefined);
  });

  return {
    shown: createMemo(() => present().filter((alert) => !isDismissed(dismissals(), alert))),
    message,
    dismiss: ({ id, signature }) => update((all) => ({ ...all, [id]: signature })),
  };
}
