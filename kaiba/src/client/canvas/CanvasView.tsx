import { Button, EmptyState, Skeleton } from "@pelen/kit/ui";
import Bot from "lucide-solid/icons/bot";
import Globe from "lucide-solid/icons/globe";
import Maximize from "lucide-solid/icons/maximize";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import { batch, createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js";
import {
  type EpicEvent,
  type Hazard,
  NODE_STATUSES,
  type NodeStatus,
  TERMINAL_NODE_STATUSES,
} from "../../shared/contracts.ts";
import { countBy } from "../../shared/epic-list.ts";
import type { NodeWait } from "../../shared/waits.ts";
import { AlertDrawer } from "../alerts/AlertDrawer.tsx";
import { AlertIndicator } from "../alerts/AlertIndicator.tsx";
import { createAlerts } from "../alerts/use-alerts.ts";
import { formatClock } from "../inspector/format.ts";
import { createInspectorFocus, Inspector } from "../inspector/Inspector.tsx";
import { ProvenanceBadge } from "../inspector/looks.tsx";
import { createMediaQuery, createReducedMotion } from "../inspector/motion.ts";
import { nowInWords, startsAfter } from "../inspector/now.ts";
import { canHaveAgent } from "../inspector/session-model.ts";
import { type NodeView, viewIn, withNode } from "../inspector/view.ts";
import { useLive } from "../lib/live.tsx";
import { currentPath, currentSearch, navigate } from "../lib/navigation.ts";
import { issueNumber, shortName } from "../lib/nodes.ts";
import { parseRoute } from "../lib/route.ts";
import { toggleSet } from "../lib/util.ts";
import type { EpicData } from "../replay/epic-data.ts";
import { healthAt, observedNodes } from "../replay/observed.ts";
import { ReplayChip, ReplayControls } from "../replay/ReplayControls.tsx";
import { createReplay } from "../replay/replay.ts";
import { hazardsAt, type Timeline } from "../replay/timeline.ts";
import { EpicLoader } from "../ui.tsx";
import { isWorldPanelOpen, setWorldPanelOpen, WorldPanel } from "../world-panel/index.tsx";
import "./canvas.css";
import {
  type Camera,
  type CameraEngine,
  clamp,
  clampCamera,
  fitCamera,
  type Insets,
  type Point,
  type Rect,
  revealCamera,
  type Size,
  zoomAt,
} from "./camera.ts";
import { EdgeLine } from "./EdgeLine.tsx";
import { edgeTone } from "./edge-tone.ts";
import { EpicStatus } from "./EpicStatus.tsx";
import { JobsPanel } from "./JobsPanel.tsx";
import { type Job, liveJobs } from "./jobs.ts";
import { type Arrow, arrowOfPress, isBehindModal, takesKeys } from "./keys.ts";
import { boundsOf, edgeEnds, isBlocked, layoutEpic, neighborOf, unionOf } from "./layout.ts";
import { NodeCard } from "./NodeCard.tsx";
import { SettingsPanel, type WaveFilter, ZoomButtons } from "./SettingsPanel.tsx";
import {
  browserStore,
  type CanvasSettings,
  type LayoutKey,
  loadPlacements,
  loadSettings,
  type Placements,
  savePlacements,
  saveSettings,
} from "./storage.ts";
import { createCamera } from "./use-camera.ts";
import { createGestures } from "./use-gestures.ts";
import { createMorph } from "./use-morph.ts";
import { createPositions } from "./use-positions.ts";
import { createWorld } from "./use-world.ts";

/** Below this zoom the small print cannot be read, so the cards show less in larger letters. */
const FAR = 0.62;
/** The page does not open further away than this, even if not everything is in sight. */
const READABLE = 0.4;

export default function CanvasView(props: { epicId: string }) {
  return (
    <EpicLoader
      epicId={props.epicId}
      loading={
        <div class="flex-1 p-4" aria-busy="true">
          <Skeleton class="h-full w-full" />
        </div>
      }
    >
      {(timeline, hazards, data) => (
        <Canvas epicId={props.epicId} timeline={timeline()} hazards={hazards()} data={data} />
      )}
    </EpicLoader>
  );
}

function Canvas(props: {
  epicId: string;
  timeline: Timeline;
  hazards: readonly Hazard[];
  data: EpicData;
}) {
  const store = browserStore();
  const reduced = createReducedMotion();
  const isPhone = createMediaQuery("(width < 48rem)");
  const [settings, setSettings] = createSignal(loadSettings(store));
  const calm = () => reduced() || !settings().animate;
  const change = (part: Partial<CanvasSettings>) => {
    saveSettings(
      store,
      setSettings((before) => ({ ...before, ...part })),
    );
  };

  // The history

  const replay = createReplay(() => props.timeline);
  /** What is observed now. A replay goes by the events alone. */
  const truth = () => (replay.live() ? props.data.truth() : undefined);
  /** As they are really doing. Everything on this page is about these. */
  const nodes = createMemo(() => observedNodes(replay.state()?.nodes ?? {}, truth()));
  const hazards = createMemo(() => hazardsAt(props.timeline, props.hazards, replay.seq()));
  const openHazards = createMemo(() => {
    const counts = new Map<string, number>();
    for (const { node, status } of hazards()) {
      if (node !== null && status === "open") counts.set(node, (counts.get(node) ?? 0) + 1);
    }
    return counts;
  });
  /** Those of now, so a replay shows none. */
  const waits = createMemo<readonly NodeWait[]>(() => (replay.live() ? props.data.waits() : []));
  const waitOf = createMemo(() => new Map(waits().map((wait) => [wait.node, wait])));
  const shortNameOf = (id: string) => shortName(props.timeline.nodes, id);
  const epic = () => (replay.state() ?? props.timeline.latest)?.epic;
  const health = createMemo(() => {
    if (replay.live()) return props.data.health();
    const state = replay.state();
    return state && healthAt(state, props.timeline.events);
  });
  const blockers = () => (replay.live() ? (props.data.health()?.blockers ?? []) : []);

  // The layout, of everything that ever existed, so a replay does not move anything

  // Columns suit a wide screen, and rows suit a phone. The user may choose otherwise on both.
  // Memos, so another setting does not count as another layout.
  const orientation = createMemo(
    () => settings().orientation ?? (isPhone() ? "vertical" : "horizontal"),
  );
  const isVertical = () => orientation() === "vertical";
  const layoutKey = createMemo((): LayoutKey => {
    if (!isVertical()) return "lanes-right";
    return isPhone() ? "compact-down" : "compact-rows";
  });
  const layout = createMemo(() =>
    layoutEpic(
      props.timeline.nodes,
      props.timeline.edges,
      orientation(),
      layoutKey() === "compact-down",
    ),
  );
  const [placements, setPlacements] = createSignal<Placements>(loadPlacements(store, props.epicId));
  const placement = () => placements()[layoutKey()] ?? {};
  // Most events move nothing, and then nothing on its way may start again.
  const target = createMemo(
    (): Record<string, Point> => {
      const moved = Object.entries(placement()).filter(([id]) => layout().positions[id]);
      return { ...layout().positions, ...Object.fromEntries(moved) };
    },
    undefined,
    { equals: areSamePoints },
  );
  const isMoved = () => Object.keys(placement()).length > 0;
  const place = (next: Record<string, Point>) => {
    const all = { ...placements(), [layoutKey()]: next };
    setPlacements(all);
    savePlacements(store, props.epicId, all);
  };
  const { frozen, morphing } = createMorph(layoutKey, target, calm);
  const { shown, hold } = createPositions(
    target,
    () => calm() || morphing(),
    () => gestures.held(),
  );
  const at = (id: string): Point => shown[id] ?? target()[id] ?? { x: 0, y: 0 };
  // Most events change no position, and then the camera has nothing to do.
  const content = createMemo(
    () => unionOf(layout().bounds, boundsOf(target(), layout().size)),
    undefined,
    { equals: isSameRect },
  );
  /** In the canonical order of the layout, which is also the order of the Tab key. */
  const visibleIds = createMemo(() => layout().order.filter((id) => nodes()[id]));
  const edges = createMemo(() => Object.keys(replay.state()?.edges ?? {}));
  /** The edges that can run straight down. In columns they never look for a way around. */
  const clearEdges = createMemo(() => {
    if (!isVertical()) return new Set<string>();
    const free = Object.keys(props.timeline.edges).filter((id) => {
      const ends = edgeEnds(id);
      return ends && !isBlocked(...ends, target(), layout().size);
    });
    return new Set(free);
  });

  // Who works

  const world = createWorld();
  const jobs = createMemo(() =>
    liveJobs(nodes(), layout().order, props.timeline.events, replay.seq(), waits(), (id) =>
      truth()?.nodes[id]?.thread?.state === "asking",
    ),
  );
  /** The time that the page shows: that of the server, or of the event in a replay. */
  const shownTime = () => {
    const event = replay.live() ? undefined : replay.event();
    return event ? Date.parse(event.ts) : world.now();
  };
  const nowOfJob = ({ id, node, event, wait }: Job) =>
    nowInWords({
      node,
      event,
      wait,
      truth: truth()?.nodes[id],
      blocker: blockers().find((blocker) => blocker.node === id),
      after: startsAfter(id, nodes(), replay.state()?.edges ?? {}, shortNameOf),
      now: shownTime(),
      nameOf: shortNameOf,
    });
  /** A chat is always that of now. */
  const chatOf = (id: string) => {
    const thread = props.data.truth()?.nodes[id]?.thread;
    if (!canHaveAgent(props.timeline.latest?.nodes[id]) && !thread) return undefined;
    return thread?.state === "asking" ? "question" : "chat";
  };

  // What is wrong

  const alerts = createAlerts({
    epicId: props.epicId,
    store,
    hazards,
    waits,
    waitsReady: props.data.waitsReady,
    threadsReady: () => {
      const truth = props.data.truth();
      return truth?.read_at != null && truth.unread.length === 0;
    },
    blockers,
    coordinatorUrl: () => props.data.truth()?.coordinator?.url,
    nameOf: shortNameOf,
    live: replay.live,
    world: () => world.latest()?.snapshot,
    now: world.now,
  });
  const stream = useLive();
  /** While the stream is lost, the host is no longer what the page shows. */
  const staleSince = () => {
    const received = stream.status() === "reconnecting" ? world.latest() : undefined;
    return received && formatClock(received.snapshot.ts);
  };
  const nameOf = (id: string) => {
    if (!Object.hasOwn(props.timeline.nodes, id)) return undefined;
    const node = nodes()[id] ?? props.timeline.nodes[id];
    return node && `${issueNumber(id, node) ?? ""} ${node.label}`.trim();
  };

  // Filters

  const [hiddenStatuses, setHiddenStatuses] = createSignal<ReadonlySet<NodeStatus>>(new Set());
  const [hiddenWaves, setHiddenWaves] = createSignal<ReadonlySet<WaveFilter>>(new Set());
  const waves = createMemo(() => {
    const found = new Set<WaveFilter>();
    for (const node of Object.values(props.timeline.nodes)) found.add(node.wave ?? "none");
    const rank = (wave: WaveFilter) => (wave === "none" ? Number.POSITIVE_INFINITY : wave);
    return [...found].sort((a, b) => rank(a) - rank(b));
  });
  const counts = createMemo(() =>
    countBy(NODE_STATUSES, Object.values(nodes()), ({ status }) => status),
  );
  const isFaded = (id: string) => {
    const node = nodes()[id];
    if (!node) return false;
    return hiddenStatuses().has(node.status) || hiddenWaves().has(node.wave ?? "none");
  };

  // The camera

  const live = createCamera();
  const { camera } = live;
  const [viewport, setViewport] = createSignal<Size>({ width: 0, height: 0 });
  const [drawerHeight, setDrawerHeight] = createSignal(0);
  const [settingsOpen, setSettingsOpen] = createSignal(window.innerWidth >= 1536);
  const [choice, setChoice] = createSignal(undefined, { equals: false });
  /**
   * The address says which node is chosen, so a reload and a copied link show the same card. A node
   * that nobody knows is ignored, also when it turns up later, until somebody chooses its card.
   */
  const selected = createMemo(() => {
    choice();
    const id = new URLSearchParams(currentSearch()).get("node") ?? undefined;
    const isKnown = id !== undefined && untrack(() => Object.hasOwn(props.timeline.nodes, id));
    return isKnown ? id : undefined;
  });
  /** Also in the address, so a reload and a link keep it. */
  const view = createMemo(() => (selected() === undefined ? "overview" : viewIn(currentSearch())));
  const setSelected = (id: string | undefined, view: NodeView = "overview") => {
    const route = parseRoute(currentPath());
    // On the way to another page the address is no longer about this canvas.
    if (route.name !== "epic" || route.view !== "canvas" || route.epicId !== props.epicId) return;
    navigate(`${currentPath()}${withNode(currentSearch(), id, view)}`, { replace: true });
  };
  /** The choice of the user for the live jobs, or while there is none, whether they are of use. */
  const [jobsOpen, setJobsOpen] = createSignal(
    untrack(
      () =>
        !isPhone() && (settings().jobs ?? (window.innerWidth >= 1280 && jobs().length > 0)),
    ),
  );
  const [alertsOpen, setAlertsOpen] = createSignal(false);
  /** The panel at the right that shows. The inspector covers it, and it returns after that. */
  const shownSide = createMemo(() => {
    if (selected() !== undefined) return undefined;
    if (alertsOpen()) return "alerts";
    return jobsOpen() ? "jobs" : undefined;
  });
  /** Every page shares this choice, but the sheet of a phone covers a lot, so there nothing remembers it. */
  const [worldSheet, setWorldSheet] = createSignal(false);
  /** The settings took its place in a narrow window. */
  const [worldAway, setWorldAway] = createSignal(false);
  /** Next to the panel of a node there is only room for it in a wide window. */
  const hasRoomBeside = () => viewport().width >= 1400;
  const shownWorld = createMemo(() => {
    if (isPhone()) return worldSheet() && selected() === undefined;
    return isWorldPanelOpen() && !worldAway() && (selected() === undefined || hasRoomBeside());
  });
  const [worldHeight, setWorldHeight] = createSignal(0);
  const [jobsHeight, setJobsHeight] = createSignal(0);
  const [alertsHeight, setAlertsHeight] = createSignal(0);
  const [ready, setReady] = createSignal(false);
  /** The whole epic stays in sight until the user looks somewhere else. */
  let following = true;
  let followsReplay = true;
  /**
   * The layout changed while a card was chosen, or the page opened with one. The sizes of the window
   * and of the drawer arrive only after that, so the card is brought into sight again with each of
   * them, until the user takes over.
   */
  let settling = false;

  /** The page shows the past, and nothing else says so. */
  const isReplayHidden = () => !replay.live() && !settingsOpen();
  /** There is no room for a panel at each side. */
  const isTight = () => viewport().width > 0 && viewport().width < 1180;
  const coverLeft = () => (settingsOpen() && !isPhone() ? 292 : 0);
  const coverRight = () => (selected() !== undefined && !isPhone() ? 388 : 0);
  /** Next to the inspector of a narrow window, the buttons at the right take a row of their own. */
  const isCramped = createMemo(
    () => !isPhone() && coverRight() > 0 && viewport().width - coverRight() < 800,
  );
  /** The side panel hangs below the title bar, so only the camera makes room for it. */
  const sideWidth = createMemo(() => ((shownSide() || shownWorld()) && !isPhone() ? 332 : 0));
  const sheetHeight = createMemo(() => {
    const side = shownSide() ?? (shownWorld() ? "world" : undefined);
    if (!side || !isPhone()) return 0;
    return { jobs: jobsHeight, alerts: alertsHeight, world: worldHeight }[side]() + 8;
  });
  /** Without the inspector and the panels at its place. */
  const bareInsets = (): Insets => {
    const side = isPhone() ? 12 : 28;
    // In a narrow title the origin of an imported epic and the replay take lines of their own.
    const lines = isPhone() || isCramped()
      ? Number(epic()?.provenance === "imported-github") + Number(isReplayHidden())
      : 0;
    // The buttons for the zoom are at the bottom.
    // There, the status of the epic is below its title, and the buttons are below both. When it is cramped, all of
    // them are below the toggle of the page, see kaiba.css.
    const top = (isPhone() ? 80 : 68) + 24 * lines + (isCramped() ? 112 : 0);
    return { top, right: side, bottom: 64, left: coverLeft() + side };
  };
  /** On a short phone a sheet leaves nothing, so everything goes behind it. */
  const orBare = (free: Insets) =>
    viewport().height - free.top - free.bottom < 80 ? bareInsets() : free;
  const homeInsets = (): Insets => {
    const bare = bareInsets();
    return orBare({
      ...bare,
      right: bare.right + sideWidth(),
      bottom: bare.bottom + sheetHeight(),
    });
  };
  const insets = (): Insets => {
    if (selected() === undefined) return homeInsets();
    const bare = bareInsets();
    // The drawer of a phone covers the buttons too.
    if (isPhone()) return { ...bare, bottom: drawerHeight() + 28 };
    return { ...bare, right: bare.right + coverRight() + sideWidth() };
  };
  const fit = () => fitCamera(content(), viewport(), orBare(insets()));
  /** Everything if it can be read then, and otherwise where the work is. */
  const home = (): Camera => {
    const all = fitCamera(content(), viewport(), homeInsets());
    if (all.zoom >= READABLE) return all;
    const { width, height, x, y } = content();
    const free = homeInsets();
    const freeWidth = viewport().width - free.left - free.right;
    const across = isVertical()
      ? freeWidth / width
      : (viewport().height - free.top - free.bottom) / height;
    const zoom = Math.max(Math.min(across, 0.8), READABLE);
    // Rows that are narrower than the window are in its middle.
    const indent = isVertical() ? Math.max(freeWidth - width * zoom, 0) / 2 : 0;
    const running = visibleIds().find((id) => nodes()[id]?.status === "running");
    const start: Camera = { x: free.left + indent - x * zoom, y: free.top - y * zoom, zoom };
    const view = running ? revealCamera(start, rectOf(running), viewport(), free) : start;
    return clampCamera(view, content(), viewport(), free);
  };
  const rectOf = (id: string): Rect => ({ ...(target()[id] ?? { x: 0, y: 0 }), ...layout().size });
  const middle = (): Point => {
    const { top, right, bottom, left } = insets();
    const { width, height } = viewport();
    return { x: (left + width - right) / 2, y: (top + height - bottom) / 2 };
  };
  /** From here on, no new size brings the whole epic or the chosen card back. */
  const stayHere = () => {
    following = false;
    settling = false;
  };
  const takeOver = () => {
    stayHere();
    followsReplay = false;
  };
  const reveal = (id: string) => {
    // Also when the card is in sight already, because the user is there now.
    settling = false;
    live.apply((engine) => {
      const next = revealCamera(engine.camera, rectOf(id), viewport(), insets());
      if (next.x === engine.camera.x && next.y === engine.camera.y) return;
      following = false;
      engine.flyTo(next);
    });
  };
  const command = (move: (engine: CameraEngine) => void) => {
    takeOver();
    live.apply(move);
  };
  const zoom = (amount: number) => command((engine) => engine.zoomBy(amount, middle()));
  const actualSize = () => command((engine) => engine.flyTo(zoomAt(engine.camera, 1, middle())));
  const showAll = () => {
    live.apply((engine) => engine.flyTo(fit()));
    settling = false;
    // From here on, a new node or a new window size fits again.
    following = selected() === undefined && fit().zoom >= READABLE;
  };

  createEffect(() => live.apply((engine) => (engine.reduced = calm())));
  createEffect(
    on(insets, (covered) => {
      live.apply((engine) => engine.setBounds(viewport(), content(), covered));
    }),
  );
  // Also when the window gets narrower while both are open.
  createEffect(() => {
    if (!isTight() || !settingsOpen()) return;
    if (selected() !== undefined || shownSide() || shownWorld()) setSettingsOpen(false);
  });
  // The choice of the user stays for the next wide window.
  createEffect(() => {
    if (isPhone()) closeSides();
  });
  let lastLayout = layoutKey();
  createEffect(
    on([viewport, content, layoutKey, settingsOpen, drawerHeight, sideWidth, sheetHeight], (now) => {
      const [size, , key] = now;
      if (size.width === 0 || size.height === 0) return;
      const chosen = selected();
      // The first view must not have to move away from the drawer.
      if (!ready() && chosen !== undefined && isPhone() && drawerHeight() === 0) return;
      // Another layout has other coordinates, so the old view would show an accidental place.
      const isNew = key !== lastLayout;
      lastLayout = key;
      if (isNew) {
        following = chosen === undefined;
        settling = !following;
      }
      live.apply((engine) => {
        engine.setBounds(size, content(), insets());
        const goal = () =>
          chosen === undefined ? home() : revealCamera(home(), rectOf(chosen), size, insets());
        if (!ready()) engine.jumpTo(goal());
        // A card that was chosen just now only has to be in sight, see `show`.
        else if (following && chosen === undefined) engine.flyTo(home());
        // Not after the card was closed again.
        else if (settling && chosen !== undefined) engine.flyTo(goal());
      });
      setReady(true);
    }),
  );
  // While playing, the card that something happens to stays in sight.
  createEffect(
    on(replay.playing, (playing) => {
      if (playing) followsReplay = true;
    }),
  );
  createEffect(
    on(replay.seq, () => {
      const node = replay.event()?.node;
      if (replay.playing() && followsReplay && node && nodes()[node]) reveal(node);
    }),
  );

  // Selection

  let root: HTMLDivElement | undefined;
  let stage: HTMLDivElement | undefined;
  let inspector: HTMLElement | undefined;
  let settingsButton: HTMLButtonElement | undefined;
  let jobsButton: HTMLButtonElement | undefined;
  let jobsPanel: HTMLElement | undefined;
  let alertsButton: HTMLButtonElement | undefined;
  let alertsPanel: HTMLElement | undefined;
  let worldButton: HTMLButtonElement | undefined;
  let worldPlace: HTMLElement | undefined;
  const closeSides = () => {
    batch(() => {
      setJobsOpen(false);
      setAlertsOpen(false);
      setWorldSheet(false);
      setWorldAway(true);
    });
  };
  /** Only a click of the user counts as a choice, and none on a phone does. */
  const chooseJobs = (open: boolean) => {
    if (!open && jobsPanel?.contains(document.activeElement)) jobsButton?.focus();
    batch(() => {
      if (open) {
        setSelected(undefined);
        setAlertsOpen(false);
        setWorldSheet(false);
      }
      setJobsOpen(open);
    });
    if (!isPhone()) change({ jobs: open });
  };
  const showAlerts = (open: boolean) => {
    if (!open && alertsPanel?.contains(document.activeElement)) alertsButton?.focus();
    batch(() => {
      if (open) {
        setSelected(undefined);
        // On a wide screen the jobs return after that.
        if (isPhone()) setJobsOpen(false);
        setWorldSheet(false);
      }
      setAlertsOpen(open);
    });
  };
  const showWorld = (open: boolean) => {
    if (!open && worldPlace?.contains(document.activeElement)) worldButton?.focus();
    batch(() => {
      if (isPhone()) {
        if (open) {
          setSelected(undefined);
          closeSides();
        }
        setWorldSheet(open);
        return;
      }
      if (open && !hasRoomBeside()) setSelected(undefined);
      setWorldAway(false);
      setWorldPanelOpen(open);
    });
  };
  const cardOf = (id: string) =>
    stage?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
  const show = (id: string) => {
    // Whatever else happens, the card that was chosen stays in sight. This comes first, because
    // closing a panel would otherwise fit everything again.
    following = false;
    settling = !ready();
    if (isTight()) setSettingsOpen(false);
    if (isPhone()) closeSides();
    if (ready()) reveal(id);
  };
  // However it was chosen: by a click, by a link, or by going back.
  createEffect(
    on(selected, (id) => {
      if (id !== undefined) show(id);
    }),
  );
  const select = (id: string, byKeyboard: boolean) => {
    if (id === selected()) show(id);
    else {
      setSelected(id);
      // The address may have named this node before anybody knew it, and then it did not change.
      setChoice();
    }
    // The drawer is far from the card in the order of the Tab key.
    if (byKeyboard) drawer.focusInspector();
  };
  /** One click from a job or an alert, and what the user types goes to the agent. */
  const openChat = (id: string) => {
    if (id === selected()) show(id);
    setSelected(id, "chat");
    setChoice();
    // Until the field of the chat is there, which then takes it.
    drawer.focusInspector();
  };
  const deselect = () => {
    const id = selected();
    if (id === undefined) return;
    drawer.returnFocus(cardOf(id) ?? stage);
    setSelected(undefined);
  };
  const pickEvent = (event: EpicEvent) => replay.seek(event.seq);

  // Input

  /** Where a card is right now, on its way to another layout. */
  const drawnAt = (id: string): Point | undefined => {
    const element = cardOf(id);
    if (!element) return undefined;
    const { e, f } = new DOMMatrix(getComputedStyle(element).transform);
    return { x: e, y: f };
  };
  const gestures = createGestures({
    live,
    positionOf: (id) => (morphing() && drawnAt(id)) || at(id),
    onHold: hold,
    onDrop: (id, point) => {
      stayHere();
      place({ ...placement(), [id]: point });
    },
    onTakeOver: takeOver,
  });

  /** Without the nodes that a filter leaves out. */
  const reachableIds = () => visibleIds().filter((id) => !isFaded(id));
  const goTo = (id: string | undefined) => {
    if (id === undefined) return;
    cardOf(id)?.focus({ preventScroll: true });
    reveal(id);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const focus = event.target as HTMLElement;
    const onStage = focus === document.body || stage?.contains(focus);
    if (!onStage || event.ctrlKey || event.metaKey) return;
    if (takesKeys(focus) || isBehindModal(root)) return;
    const node = focus.closest<HTMLElement>("[data-node]")?.dataset.node;
    const arrow = arrowOfPress(event);
    if (arrow) {
      event.preventDefault();
      const [x, y] = STEPS[arrow];
      if (node !== undefined && event.altKey) {
        const from = target()[node];
        // First, because a new place can change the bounds.
        stayHere();
        if (from) place({ ...placement(), [node]: { x: from.x + x * 24, y: from.y + y * 24 } });
        reveal(node);
      } else if (node !== undefined) {
        const points = Object.fromEntries(reachableIds().map((id) => [id, target()[id] ?? at(id)]));
        const next = neighborOf(node, arrow, points);
        if (next !== undefined) goTo(next);
      } else {
        const step = event.shiftKey ? 240 : 80;
        command((engine) => {
          const { camera: now } = engine;
          const moved = { ...now, x: now.x - x * step, y: now.y - y * step };
          engine.flyTo(clampCamera(moved, content(), viewport(), insets()));
        });
      }
      return;
    }
    if (event.altKey) return;
    const action = {
      "+": () => zoom(0.3),
      "=": () => zoom(0.3),
      "-": () => zoom(-0.3),
      "0": actualSize,
      f: showAll,
      F: showAll,
      g: () => goTo(reachableIds()[0]),
      G: () => goTo(reachableIds().at(-1)),
    }[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  };

  const drawer = createInspectorFocus({
    root: () => root,
    inspector: () => inspector,
    onEscape: () => {
      if (isBehindModal(root)) return;
      if (view() === "chat" && chatOf(selected()!)) setSelected(selected(), "overview");
      else if (selected() !== undefined) deselect();
      else if (alertsOpen()) showAlerts(false);
      else if (isPhone() && jobsOpen()) chooseJobs(false);
      else if (isPhone() && worldSheet()) showWorld(false);
      else if (isPhone() && settingsOpen()) {
        setSettingsOpen(false);
        settingsButton?.focus();
      }
    },
    onKeyDown,
  });
  const observe = (element: HTMLElement, report: (size: Size) => void) => {
    const observer = new ResizeObserver(() => {
      report({ width: element.offsetWidth, height: element.offsetHeight });
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  };

  const grid = () => {
    // The dots spread with the zoom, and halve their distance before they get lost.
    let size = 24 * camera().zoom;
    while (size < 15) size *= 2;
    while (size > 40) size /= 2;
    return size;
  };
  /** The last zoom at rest. What a card shows depends on it, and changes only between two moves. */
  const restingZoom = createMemo<number>(
    (before) => (live.moving() || gestures.grip() ? before : camera().zoom),
    camera().zoom,
  );
  const isFar = createMemo(() => restingZoom() < FAR);
  /** The names of the lanes shrink less than the lanes. */
  const lettering = () => clamp(0.85 / restingZoom(), 1, 1.9);
  const laneNodes = (ids: readonly string[]) => ids.flatMap((id) => nodes()[id] ?? []);

  return (
    <div
      ref={root}
      class="canvas"
      data-calm={calm() ? "" : undefined}
      data-replay={isReplayHidden() ? "" : undefined}
      style={{ "--cover-right": `${coverRight()}px` }}
    >
      <div
        ref={(element) => {
          stage = element;
          gestures.attach(element);
          observe(element, setViewport);
        }}
        role="group"
        aria-label="Workflow canvas"
        aria-describedby="canvas-keys"
        tabindex="0"
        class="canvas-stage"
        classList={{ "is-far": isFar() }}
        data-testid="stage"
        data-grip={gestures.grip()}
        style={{
          // Not a custom property: all cards would inherit it, and be styled anew in every frame.
          "background-size": `${grid()}px ${grid()}px`,
          "background-position": `${camera().x}px ${camera().y}px`,
        }}
        onClick={(event) => {
          const id = event.target.closest<HTMLElement>("[data-node]")?.dataset.node;
          if (id === undefined) deselect();
          else select(id, event.detail === 0);
        }}
        onFocusIn={(event) => {
          const id = event.target.closest<HTMLElement>("[data-node]")?.dataset.node;
          if (id !== undefined && event.target.matches(":focus-visible")) reveal(id);
        }}
      >
        <p id="canvas-keys" class="sr-only">
          Arrow keys or H, J, K and L pan, plus and minus zoom, 0 shows 100 percent and F fits
          everything. On a card, the same keys go to the next card, and with Alt they move the card.
          G goes to the first card, Shift with G to the last, and Escape closes the details.
        </p>
        <div
          class="canvas-world"
          data-testid="world"
          data-morph={morphing() ? "" : undefined}
          data-moving={live.moving() || gestures.grip() ? "" : undefined}
          style={{
            transform: `translate(${camera().x}px, ${camera().y}px) scale(${camera().zoom})`,
            visibility: ready() ? "visible" : "hidden",
          }}
        >
          <Show when={settings().lanes}>
            <div style={{ "--lettering": lettering() }}>
              <For each={layout().lanes}>
                {(lane) => {
                  const present = () => laneNodes(lane.nodeIds);
                  const done = () =>
                    present().filter(({ status }) => TERMINAL_NODE_STATUSES.includes(status)).length;
                  return (
                    <div
                      class="lane"
                      data-lane={lane.id}
                      style={{
                        left: `${lane.rect.x}px`,
                        top: `${lane.rect.y}px`,
                        width: `${lane.rect.width}px`,
                        height: `${lane.rect.height}px`,
                      }}
                    >
                      <div class="lane-title">
                        {lane.label}
                        <span class="lane-count">
                          {done()}/{present().length}
                          <span class="sr-only"> finished</span>
                        </span>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
          <svg class="canvas-edges" aria-hidden="true">
            <For each={edges()}>
              {(id) => {
                const [from = "", to = ""] = edgeEnds(id) ?? [];
                const kind = createMemo(() => replay.state()?.edges[id]?.kind);
                const tone = createMemo(() => {
                  const [start, end] = [nodes()[from], nodes()[to]];
                  return start && end && edgeTone(start, end);
                });
                return (
                  <Show when={tone()}>
                    <EdgeLine
                      id={id}
                      kind={kind() ?? "depends_on"}
                      tone={tone() ?? "idle"}
                      from={at(from)}
                      to={at(to)}
                      size={layout().size}
                      orientation={orientation()}
                      clear={clearEdges().has(id)}
                      faded={isFaded(from) || isFaded(to)}
                      frozen={frozen()}
                    />
                  </Show>
                );
              }}
            </For>
          </svg>
          <For each={visibleIds()}>
            {(id) => (
              <Show when={nodes()[id]}>
                {(node) => (
                  <NodeCard
                    id={id}
                    node={node()}
                    at={at(id)}
                    size={layout().size}
                    orientation={orientation()}
                    selected={selected() === id}
                    current={!replay.live() && replay.event()?.node === id}
                    faded={isFaded(id)}
                    held={gestures.held() === id}
                    openHazards={openHazards().get(id) ?? 0}
                    wait={waitOf().get(id)}
                    now={world.now()}
                    nameOf={shortNameOf}
                  />
                )}
              </Show>
            )}
          </For>
        </div>
      </div>

      <Show when={props.timeline.lastSeq === 0}>
        <div class="pointer-events-none absolute inset-0 grid place-items-center p-6">
          <EmptyState
            title="No events yet"
            description="The first event of this epic appears here."
          />
        </div>
      </Show>

      <div class="canvas-bar" data-cramped={isCramped() ? "" : undefined}>
        <div class="canvas-title pointer-events-none z-10 flex items-start gap-2">
          <Button
            variant="outline"
            class="press pointer-events-auto shrink-0 bg-popover shadow-md max-md:w-11 max-md:px-0"
            ref={settingsButton}
            aria-label="Settings"
            aria-expanded={settingsOpen()}
            aria-controls="canvas-settings"
            onClick={() => {
              batch(() => {
                if (isTight() && !settingsOpen()) {
                  closeSides();
                  setSelected(undefined);
                }
                setSettingsOpen((open) => !open);
              });
            }}
          >
            <SlidersHorizontal class="size-4" aria-hidden="true" />
            <span class="max-md:hidden">Settings</span>
          </Button>
          <div class="canvas-head">
            <h1 class="min-w-0 truncate text-sm font-semibold" title={epic()?.title}>
              {epic()?.title ?? props.epicId}
            </h1>
            <Show when={epic()}>
              {(info) => (
                <>
                  <span class="canvas-repo text-xs text-muted-foreground max-md:hidden">
                    {info().repo} #{info().issue}
                  </span>
                  <ProvenanceBadge provenance={info().provenance} />
                </>
              )}
            </Show>
            <Show when={health()}>
              {(health) => (
                <EpicStatus
                  health={health()}
                  seq={replay.live() ? undefined : replay.seq()}
                  now={shownTime()}
                  shortNameOf={shortNameOf}
                  nameOf={nameOf}
                  coordinatorUrl={props.data.truth()?.coordinator?.url}
                  unread={truth()?.unread ?? []}
                  onPick={({ node, kind }, byKeyboard) => {
                    if (kind === "question" && chatOf(node)) openChat(node);
                    else select(node, byKeyboard);
                  }}
                />
              )}
            </Show>
            <Show when={isReplayHidden()}>
              <ReplayChip replay={replay} />
            </Show>
          </div>
        </div>
        <div class="canvas-sides z-10 flex gap-2">
          <Button
            variant="outline"
            class="press bg-popover px-3 shadow-md"
            ref={jobsButton}
            aria-label={`Jobs: ${jobs().length || "none"} active`}
            aria-expanded={shownSide() === "jobs"}
            aria-controls="canvas-jobs"
            onClick={() => chooseJobs(shownSide() !== "jobs")}
          >
            <Bot class="size-4" aria-hidden="true" />
            Jobs
            <Count value={jobs().length} />
          </Button>
          <AlertIndicator
            ref={(element) => (alertsButton = element)}
            alerts={alerts.shown()}
            message={alerts.message()}
            controls="canvas-alerts"
            open={shownSide() === "alerts"}
            onToggle={() => showAlerts(shownSide() !== "alerts")}
          />
          <Button
            variant="outline"
            class="press bg-popover px-3 shadow-md aria-expanded:border-primary/50 max-md:w-11 max-md:px-0"
            ref={worldButton}
            aria-label="World"
            title="The state of this computer"
            aria-expanded={shownWorld()}
            aria-controls="canvas-host"
            onClick={() => showWorld(!shownWorld())}
          >
            <Globe class="size-4" aria-hidden="true" />
            <span class="max-md:hidden">World</span>
          </Button>
        </div>
      </div>

      <SettingsPanel
        open={settingsOpen()}
        replay={<ReplayControls replay={replay} timeline={props.timeline} />}
        settings={settings()}
        orientation={orientation()}
        onChange={change}
        reducedMotion={reduced()}
        counts={counts()}
        hiddenStatuses={hiddenStatuses()}
        onToggleStatus={(status) => setHiddenStatuses((set) => toggleSet(set, status))}
        waves={waves()}
        hiddenWaves={hiddenWaves()}
        onToggleWave={(wave) => setHiddenWaves((set) => toggleSet(set, wave))}
        onShowAll={() => {
          setHiddenStatuses(new Set<NodeStatus>());
          setHiddenWaves(new Set<WaveFilter>());
        }}
        zoom={camera().zoom}
        onZoom={zoom}
        onActualSize={actualSize}
        onFit={showAll}
        canReset={isMoved()}
        onReset={() => place({})}
      />

      <div class="canvas-zoom z-10 rounded-lg shadow-md">
        <div class="max-md:hidden">
          <ZoomButtons zoom={camera().zoom} onZoom={zoom} onActualSize={actualSize} />
        </div>
        <Button
          variant="outline"
          size="icon"
          class="press bg-popover"
          aria-label="Fit to screen"
          title="Fit to screen"
          onClick={showAll}
        >
          <Maximize class="size-4" aria-hidden="true" />
        </Button>
      </div>

      <div class="canvas-rail" style={{ "--world-height": `${shownWorld() ? worldHeight() : 0}px` }}>
        <div
          ref={(element) => {
            worldPlace = element;
            observe(element, ({ height }) => setWorldHeight(height));
          }}
          id="canvas-host"
          class="canvas-world-place"
        >
          <WorldPanel open={shownWorld()} onClose={() => showWorld(false)} class="w-full" />
        </div>
        <JobsPanel
          ref={(element) => {
            jobsPanel = element;
            observe(element, ({ height }) => setJobsHeight(height));
          }}
          open={shownSide() === "jobs"}
          jobs={jobs()}
          replaying={!replay.live()}
          now={shownTime()}
          nowOf={nowOfJob}
          chatOf={({ id }) => chatOf(id)}
          onPick={select}
          onChat={openChat}
          onClose={() => chooseJobs(false)}
        />
        <AlertDrawer
          ref={(element) => {
            alertsPanel = element;
            observe(element, ({ height }) => setAlertsHeight(height));
          }}
          id="canvas-alerts"
          open={shownSide() === "alerts"}
          alerts={alerts.shown()}
          seq={replay.live() ? undefined : replay.seq()}
          now={world.now()}
          staleSince={staleSince()}
          nameOf={nameOf}
          onPick={select}
          onAnswer={(id) => (chatOf(id) ? openChat(id) : select(id, false))}
          onDismiss={alerts.dismiss}
          onClose={() => showAlerts(false)}
        />
      </div>

      <Inspector
        epicId={props.epicId}
        ref={(element) => {
          inspector = element;
          observe(element, ({ height }) => setDrawerHeight(height));
        }}
        selection={selected() === undefined ? undefined : { node: selected() }}
        view={view()}
        onView={(next) => setSelected(selected(), next)}
        timeline={props.timeline}
        seq={replay.seq()}
        hazards={hazards()}
        latestHazards={props.hazards}
        data={props.data}
        now={shownTime()}
        onClose={deselect}
        onPickEvent={pickEvent}
      />
    </div>
  );
}

const Count = (props: { value: number }) => (
  <Show when={props.value > 0}>
    <span class="rounded-full bg-muted px-1.5 text-[11px] leading-4 font-semibold tabular-nums">
      {props.value}
    </span>
  </Show>
);

const isSameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const areSamePoints = (a: Record<string, Point>, b: Record<string, Point>) => {
  const all = Object.entries(a);
  return (
    all.length === Object.keys(b).length &&
    all.every(([id, { x, y }]) => b[id]?.x === x && b[id]?.y === y)
  );
};

const STEPS: Record<Arrow, readonly [x: number, y: number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
};
