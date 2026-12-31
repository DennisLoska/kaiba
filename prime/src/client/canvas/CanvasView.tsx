import { Alert, AlertDescription, AlertTitle, Button, EmptyState, Skeleton } from "@pelen/kit/ui";
import Maximize from "lucide-solid/icons/maximize";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import {
  type EpicEvent,
  type Hazard,
  NODE_STATUSES,
  type NodeStatus,
  TERMINAL_NODE_STATUSES,
} from "../../shared/contracts.ts";
import { Inspector } from "../inspector/Inspector.tsx";
import { ProvenanceBadge } from "../inspector/looks.tsx";
import { createMediaQuery, createReducedMotion } from "../inspector/motion.ts";
import { createEpicData } from "../replay/epic-data.ts";
import { ReplayDock } from "../replay/ReplayDock.tsx";
import { createReplay } from "../replay/replay.ts";
import { hazardsAt, type Timeline } from "../replay/timeline.ts";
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
import { EdgeLine, edgeTone } from "./EdgeLine.tsx";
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
import { createPositions } from "./use-positions.ts";

/** Below this zoom the small print cannot be read, so the cards show less in larger letters. */
const FAR = 0.62;
/** The page does not open further away than this, even if not everything is in sight. */
const READABLE = 0.4;

export default function CanvasView(props: { epicId: string }) {
  const data = createEpicData(props.epicId);
  return (
    <Switch
      fallback={
        <div class="flex-1 p-4" aria-busy="true">
          <Skeleton class="h-full w-full" />
        </div>
      }
    >
      <Match when={data.timeline()}>
        {(timeline) => (
          <Canvas epicId={props.epicId} timeline={timeline()} hazards={data.hazards()} />
        )}
      </Match>
      <Match when={data.error()}>
        <div class="mx-auto w-full max-w-2xl px-4 py-10">
          <Alert variant="destructive">
            <AlertTitle>This epic could not be loaded</AlertTitle>
            <AlertDescription>{String(data.error())}</AlertDescription>
          </Alert>
        </div>
      </Match>
    </Switch>
  );
}

function Canvas(props: { epicId: string; timeline: Timeline; hazards: readonly Hazard[] }) {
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
  const nodes = createMemo(() => replay.state()?.nodes ?? {});
  const hazards = createMemo(() => hazardsAt(props.timeline, props.hazards, replay.seq()));
  const openHazards = createMemo(() => {
    const counts = new Map<string, number>();
    for (const { node, status } of hazards()) {
      if (node !== null && status === "open") counts.set(node, (counts.get(node) ?? 0) + 1);
    }
    return counts;
  });
  const epic = () => (replay.state() ?? props.timeline.latest)?.epic;

  // The layout, of everything that ever existed, so a replay does not move anything

  // Columns suit a wide screen, and rows suit a phone. The user may choose otherwise on both.
  const orientation = () => settings().orientation ?? (isPhone() ? "vertical" : "horizontal");
  // Memos, so another setting does not count as another layout.
  const mode = createMemo(() => settings().mode);
  const direction = createMemo(() => (orientation() === "vertical" ? "down" : "right"));
  const layoutKey = createMemo((): LayoutKey => {
    const isWide = direction() === "down" && !isPhone();
    return `${mode()}-${isWide ? "rows" : direction()}`;
  });
  const layout = createMemo(() =>
    layoutEpic(props.timeline.nodes, props.timeline.edges, mode(), direction(), isPhone()),
  );
  const [placements, setPlacements] = createSignal<Placements>(loadPlacements(store, props.epicId));
  const placement = () => placements()[layoutKey()] ?? {};
  const target = createMemo(() => {
    const moved = Object.entries(placement()).filter(([id]) => layout().positions[id]);
    return { ...layout().positions, ...Object.fromEntries(moved) };
  });
  const isMoved = () => Object.keys(placement()).length > 0;
  const place = (next: Record<string, Point>) => {
    const all = { ...placements(), [layoutKey()]: next };
    setPlacements(all);
    savePlacements(store, props.epicId, all);
  };
  const { shown, hold } = createPositions(target, calm, () => gestures.held());
  const at = (id: string): Point => shown[id] ?? target()[id] ?? { x: 0, y: 0 };
  // Most events change no position, and then the camera has nothing to do.
  const content = createMemo(
    () => unionOf(layout().bounds, boundsOf(target(), layout().size)),
    undefined,
    { equals: isSameRect },
  );
  /** In the order of the layout, which is also the order of the Tab key. */
  const nodeIds = createMemo(() => {
    const lanes = layoutEpic(props.timeline.nodes, props.timeline.edges, "lanes", "right").lanes;
    return lanes.flatMap((lane) => lane.nodeIds);
  });
  const visibleIds = createMemo(() => nodeIds().filter((id) => nodes()[id]));
  const edges = createMemo(() => Object.keys(replay.state()?.edges ?? {}));
  /** The edges that can run straight down. To the right they never look for a way around. */
  const clearEdges = createMemo(() => {
    if (direction() === "right") return new Set<string>();
    const free = Object.keys(props.timeline.edges).filter((id) => {
      const ends = edgeEnds(id);
      return ends && !isBlocked(...ends, target(), layout().size);
    });
    return new Set(free);
  });

  // Filters

  const [hiddenStatuses, setHiddenStatuses] = createSignal<ReadonlySet<NodeStatus>>(new Set());
  const [hiddenWaves, setHiddenWaves] = createSignal<ReadonlySet<WaveFilter>>(new Set());
  const toggled = <T,>(set: ReadonlySet<T>, value: T): ReadonlySet<T> => {
    const next = new Set(set);
    if (!next.delete(value)) next.add(value);
    return next;
  };
  const waves = createMemo(() => {
    const found = new Set<WaveFilter>();
    for (const node of Object.values(props.timeline.nodes)) found.add(node.wave ?? "none");
    const rank = (wave: WaveFilter) => (wave === "none" ? Number.POSITIVE_INFINITY : wave);
    return [...found].sort((a, b) => rank(a) - rank(b));
  });
  const counts = createMemo(() => {
    const result = Object.fromEntries(NODE_STATUSES.map((status) => [status, 0]));
    for (const { status } of Object.values(nodes())) result[status] = (result[status] ?? 0) + 1;
    return result as Record<NodeStatus, number>;
  });
  const isFaded = (id: string) => {
    const node = nodes()[id];
    if (!node) return false;
    return hiddenStatuses().has(node.status) || hiddenWaves().has(node.wave ?? "none");
  };

  // The camera

  const live = createCamera();
  const { camera } = live;
  const [viewport, setViewport] = createSignal<Size>({ width: 0, height: 0 });
  const [dockHeight, setDockHeight] = createSignal(0);
  const [drawerHeight, setDrawerHeight] = createSignal(0);
  const [settingsOpen, setSettingsOpen] = createSignal(window.innerWidth >= 1536);
  const [selected, setSelected] = createSignal<string>();
  const [ready, setReady] = createSignal(false);
  /** The whole epic stays in sight until the user looks somewhere else. */
  let following = true;
  let followsReplay = true;
  /**
   * The layout changed while a card was chosen. The sizes of the window and of the drawer arrive only
   * after that, so the card is brought into sight again with each of them, until the user takes over.
   */
  let settling = false;

  /** There is no room for a panel at each side. */
  const isTight = () => viewport().width < 1180;
  const coverLeft = () => (settingsOpen() && !isPhone() ? 292 : 0);
  const coverRight = () => (selected() !== undefined && !isPhone() ? 388 : 0);
  const homeInsets = (): Insets => {
    const side = isPhone() ? 12 : 28;
    // On a phone the origin of an imported epic takes a second line in the title.
    const top = isPhone() && epic()?.provenance === "imported-github" ? 88 : 68;
    return { top, right: side, bottom: dockHeight() + 28, left: coverLeft() + side };
  };
  const insets = (): Insets => {
    const home = homeInsets();
    const sheet = selected() !== undefined && isPhone() ? drawerHeight() : 0;
    return { ...home, right: home.right + coverRight(), bottom: home.bottom + sheet };
  };
  const fit = () => {
    const free = insets();
    // On a short phone the drawer leaves nothing, so everything fits behind it.
    const isCovered = viewport().height - free.top - free.bottom < 80;
    return fitCamera(content(), viewport(), isCovered ? homeInsets() : free);
  };
  /** Everything if it can be read then, and otherwise where the work is. */
  const home = (): Camera => {
    const all = fitCamera(content(), viewport(), homeInsets());
    if (all.zoom >= READABLE) return all;
    const { width, height, x, y } = content();
    const free = homeInsets();
    const isDown = direction() === "down";
    const freeWidth = viewport().width - free.left - free.right;
    const across = isDown
      ? freeWidth / width
      : (viewport().height - free.top - free.bottom) / height;
    const zoom = Math.max(Math.min(across, 0.8), READABLE);
    // Rows that are narrower than the window are in its middle.
    const indent = isDown ? Math.max(freeWidth - width * zoom, 0) / 2 : 0;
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
  const takeOver = () => {
    following = false;
    followsReplay = false;
    settling = false;
  };
  const reveal = (id: string) => {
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
    if (isTight() && settingsOpen() && selected() !== undefined) setSettingsOpen(false);
  });
  let lastLayout = layoutKey();
  createEffect(
    on([viewport, content, layoutKey, settingsOpen, () => dockHeight() > 0, drawerHeight], (now) => {
      const [size, , key] = now;
      if (size.width === 0 || size.height === 0) return;
      // Another layout has other coordinates, so the old view would show an accidental place.
      const isNew = key !== lastLayout;
      lastLayout = key;
      const chosen = selected();
      if (isNew) {
        following = chosen === undefined;
        settling = !following;
      }
      live.apply((engine) => {
        engine.setBounds(size, content(), insets());
        if (!ready()) engine.jumpTo(home());
        else if (following) engine.flyTo(home());
        else if (settling && chosen !== undefined) {
          engine.flyTo(revealCamera(home(), rectOf(chosen), size, insets()));
        }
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

  let stage: HTMLDivElement | undefined;
  let inspector: HTMLElement | undefined;
  let settingsButton: HTMLButtonElement | undefined;
  const cardOf = (id: string) =>
    stage?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"]`);
  const select = (id: string, byKeyboard: boolean) => {
    // Whatever else happens, the card that was chosen stays in sight. This comes first, because
    // closing a panel would otherwise fit everything again.
    following = false;
    settling = false;
    if (isTight()) setSettingsOpen(false);
    setSelected(id);
    reveal(id);
    // The drawer is far from the card in the order of the Tab key.
    if (byKeyboard) inspector?.focus({ preventScroll: true });
  };
  const deselect = () => {
    const id = selected();
    if (id === undefined) return;
    if (inspector?.contains(document.activeElement)) {
      (cardOf(id) ?? stage)?.focus({ preventScroll: true });
    }
    setSelected(undefined);
  };
  const pickEvent = (event: EpicEvent) => replay.seek(event.seq);

  // Input

  const gestures = createGestures({
    live,
    positionOf: at,
    onHold: hold,
    onDrop: (id, point) => {
      following = false;
      place({ ...placement(), [id]: point });
    },
    onTakeOver: takeOver,
  });

  const onKeyDown = (event: KeyboardEvent) => {
    const focus = event.target as HTMLElement;
    const onStage = focus === document.body || stage?.contains(focus);
    if (event.key === "Escape" && !event.defaultPrevented) {
      if (!onStage && !root?.contains(focus)) return;
      if (selected() !== undefined) deselect();
      else if (isPhone() && settingsOpen()) {
        setSettingsOpen(false);
        settingsButton?.focus();
      }
      return;
    }
    if (!onStage || event.ctrlKey || event.metaKey) return;
    const node = focus.closest<HTMLElement>("[data-node]")?.dataset.node;
    if (isArrow(event.key)) {
      event.preventDefault();
      const [x, y] = ARROWS[event.key];
      if (node !== undefined && event.altKey) {
        const from = target()[node];
        following = false;
        if (from) place({ ...placement(), [node]: { x: from.x + x * 24, y: from.y + y * 24 } });
        reveal(node);
      } else if (node !== undefined) {
        const reachable = visibleIds().filter((id) => !isFaded(id));
        const points = Object.fromEntries(reachable.map((id) => [id, target()[id] ?? at(id)]));
        const next = neighborOf(node, event.key, points);
        if (next === undefined) return;
        cardOf(next)?.focus({ preventScroll: true });
        reveal(next);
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
    }[event.key.toLowerCase()];
    if (!action) return;
    event.preventDefault();
    action();
  };

  let root: HTMLDivElement | undefined;
  onMount(() => {
    window.addEventListener("keydown", onKeyDown);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown));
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
      ref={(element) => {
        root = element;
      }}
      class="canvas"
      data-calm={calm() ? "" : undefined}
      data-narrow={viewport().width - coverLeft() - coverRight() < 1080 ? "" : undefined}
      style={{
        "--dock-height": `${dockHeight()}px`,
        "--cover-left": `${coverLeft()}px`,
        "--cover-right": `${coverRight()}px`,
      }}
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
          Arrow keys pan, plus and minus zoom, 0 shows 100 percent and F fits everything. On a card,
          arrow keys go to the next card, and Alt with an arrow key moves the card.
        </p>
        <div
          class="canvas-world"
          data-testid="world"
          data-moving={live.moving() || gestures.grip() ? "" : undefined}
          style={{
            transform: `translate(${camera().x}px, ${camera().y}px) scale(${camera().zoom})`,
            visibility: ready() ? "visible" : "hidden",
          }}
        >
          <Show when={settings().lanes}>
            <div style={{ "--lettering": lettering() }}>
              <For each={layout().lanes}>
                {(lane) => (
                  <div
                    class="lane"
                    data-lane={lane.id}
                    data-header={layout().header}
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
                        {
                          laneNodes(lane.nodeIds).filter(({ status }) =>
                            TERMINAL_NODE_STATUSES.includes(status),
                          ).length
                        }
                        /{laneNodes(lane.nodeIds).length}
                        <span class="sr-only"> finished</span>
                      </span>
                    </div>
                  </div>
                )}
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
                  return start && end && edgeTone(start.status, end.status);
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
                      direction={direction()}
                      crowded={mode() === "compact" || direction() === "down"}
                      clear={clearEdges().has(id)}
                      faded={isFaded(from) || isFaded(to)}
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
                    mode={settings().mode}
                    selected={selected() === id}
                    current={!replay.live() && replay.event()?.node === id}
                    faded={isFaded(id)}
                    held={gestures.held() === id}
                    openHazards={openHazards().get(id) ?? 0}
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

      <div class="pointer-events-none absolute inset-x-3 top-3 z-10 flex items-start gap-2">
        <Button
          variant="outline"
          class="press pointer-events-auto shrink-0 bg-popover shadow-md max-md:w-11 max-md:px-0"
          ref={(element: HTMLButtonElement) => {
            settingsButton = element;
          }}
          aria-label="Settings"
          aria-expanded={settingsOpen()}
          aria-controls="canvas-settings"
          onClick={() => {
            if (isTight()) setSelected(undefined);
            setSettingsOpen((open) => !open);
          }}
        >
          <SlidersHorizontal class="size-4" aria-hidden="true" />
          <span class="max-md:hidden">Settings</span>
        </Button>
        <div class="pointer-events-auto flex min-h-9 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg border border-border bg-popover px-3 py-1.5 shadow-md max-md:min-h-11">
          <h1 class="min-w-0 truncate text-sm font-semibold" title={epic()?.title}>
            {epic()?.title ?? props.epicId}
          </h1>
          <Show when={epic()}>
            {(info) => (
              <>
                <span class="text-xs text-muted-foreground max-md:hidden">
                  {info().repo} #{info().issue}
                </span>
                <ProvenanceBadge provenance={info().provenance} />
              </>
            )}
          </Show>
        </div>
      </div>

      <SettingsPanel
        open={settingsOpen()}
        settings={settings()}
        orientation={orientation()}
        onChange={change}
        reducedMotion={reduced()}
        counts={counts()}
        hiddenStatuses={hiddenStatuses()}
        onToggleStatus={(status) => setHiddenStatuses((set) => toggled(set, status))}
        waves={waves()}
        hiddenWaves={hiddenWaves()}
        onToggleWave={(wave) => setHiddenWaves((set) => toggled(set, wave))}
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

      <ReplayDock
        ref={(element) => observe(element, ({ height }) => setDockHeight(height))}
        replay={replay}
        timeline={props.timeline}
      />
      <Inspector
        ref={(element) => {
          inspector = element;
          observe(element, ({ height }) => setDrawerHeight(height));
        }}
        selection={selected() === undefined ? undefined : { node: selected() }}
        timeline={props.timeline}
        seq={replay.seq()}
        hazards={hazards()}
        onClose={deselect}
        onPickEvent={pickEvent}
      />
    </div>
  );
}

const isSameRect = (a: Rect, b: Rect) =>
  a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

const ARROWS = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
} as const;
const isArrow = (key: string): key is keyof typeof ARROWS => Object.hasOwn(ARROWS, key);
