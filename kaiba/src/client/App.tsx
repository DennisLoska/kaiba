import {
  AppShell,
  Button,
  EmptyState,
  IconAlert,
  type NavItem,
  Skeleton,
  ThemeSwitcher,
} from "@pelen/kit/ui";
import Cpu from "lucide-solid/icons/cpu";
import FileText from "lucide-solid/icons/file-text";
import LayoutDashboard from "lucide-solid/icons/layout-dashboard";
import ListTree from "lucide-solid/icons/list-tree";
import Workflow from "lucide-solid/icons/workflow";
import {
  createEffect,
  createMemo,
  ErrorBoundary,
  lazy,
  Match,
  on,
  type ParentProps,
  Show,
  Suspense,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { LiveBadge } from "./LiveBadge.tsx";
import { LiveProvider } from "./lib/live.tsx";
import { AppLink, currentPath, navigate } from "./lib/navigation.ts";
import { type EpicView, epicPath, parseRoute, RESOURCES_PATH } from "./lib/route.ts";
import { HostStrip } from "./resources/HostStrip.tsx";
import { HostProvider } from "./resources/host.tsx";

const DashboardView = lazy(() => import("./dashboard/DashboardView.tsx"));
const ResourcesView = lazy(() => import("./resources/ResourcesView.tsx"));
/** Each view gets a new instance per epic, so `epicId` never changes while it is mounted. */
const EPIC_VIEW_COMPONENTS = {
  canvas: lazy(() => import("./canvas/CanvasView.tsx")),
  sequence: lazy(() => import("./sequence/SequenceView.tsx")),
  summary: lazy(() => import("./summary/SummaryView.tsx")),
};
const EPIC_TABS: { view: EpicView; label: string; icon: NavItem["icon"] }[] = [
  { view: "canvas", label: "Canvas", icon: Workflow },
  { view: "sequence", label: "Sequence", icon: ListTree },
  { view: "summary", label: "Summary", icon: FileText },
];
/** In the header of every page. The tabs of an epic follow them. */
const TOP_TABS: NavItem[] = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard, match: "exact" },
  { href: RESOURCES_PATH, label: "Resources", icon: Cpu, match: "exact" },
];

export function App() {
  const route = createMemo(() => parseRoute(currentPath()));
  const epic = () => {
    const current = route();
    return current.name === "epic" ? current : undefined;
  };
  const epicId = createMemo(() => epic()?.epicId);
  const nav = createMemo<NavItem[]>(() => {
    const id = epicId();
    if (id === undefined) return TOP_TABS;
    const tabs = EPIC_TABS.map(({ view, label, icon }) => ({
      href: epicPath(id, view),
      label,
      icon,
      match: "exact" as const,
    }));
    return [...TOP_TABS, ...tabs];
  });

  createEffect(() => {
    const tab = EPIC_TABS.find(({ view }) => view === epic()?.view);
    if (tab) document.title = `${tab.label} · ${epicId()} · Kaiba`;
    else document.title = route().name === "resources" ? "Resources · Kaiba" : "Kaiba";
  });

  return (
    <LiveProvider>
      <HostProvider>
        <AppShell
          layout="header"
          navVariant="tabs"
          mobileNav="bottom-bar"
          // Five tabs fit into the header of a tablet without their icons, and into the bar of a
          // small phone without the space around their labels.
          class="horizon max-lg:[&_header_nav_svg]:hidden max-[24rem]:[&_nav_li_a]:px-0"
          // The canvas fills the space between the bars. Every other page scrolls.
          fillViewport={epic()?.view === "canvas"}
          currentPath={currentPath()}
          link={AppLink}
          nav={nav()}
          brand={<Brand />}
          // Only from 1024px on. The tabs of an epic need more room next to it.
          statusStrip={<HostStrip class={epic() ? "max-xl:hidden" : undefined} />}
          headerActions={
            <>
              <LiveBadge />
              <ThemeSwitcher align="end" />
            </>
          }
        >
          <ErrorBoundary fallback={(error, reset) => <ViewCrashed error={error} reset={reset} />}>
            <Suspense fallback={<ViewLoading />}>
              <Switch fallback={<NotFound />}>
                <Match when={route().name === "dashboard"}>
                  <DashboardView />
                </Match>
                <Match when={route().name === "resources"}>
                  <ResourcesView />
                </Match>
                <Match when={epicId()} keyed>
                  {(id) => (
                    <Show when={epic()?.view} keyed>
                      {(view) => <Dynamic component={EPIC_VIEW_COMPONENTS[view]} epicId={id} />}
                    </Show>
                  )}
                </Match>
              </Switch>
            </Suspense>
          </ErrorBoundary>
        </AppShell>
      </HostProvider>
    </LiveProvider>
  );
}

function Brand() {
  return (
    <AppLink
      href="/"
      class="press inline-flex items-center gap-2 rounded-md tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img src="/favicon.svg" alt="" width="24" height="24" class="size-6" />
      {/* One flex item, so the gap does not split the word. */}
      <span>
        K<span class="kaiba-brand-ai">ai</span>ba
      </span>
    </AppLink>
  );
}

function Centered(props: ParentProps) {
  return (
    <div class="mx-auto flex min-h-[60vh] w-full max-w-2xl items-center justify-center px-4 py-12">
      {props.children}
    </div>
  );
}

function ViewLoading() {
  return (
    <div class="mx-auto w-full max-w-6xl space-y-4 px-4 py-6 md:px-6" aria-busy="true">
      <Skeleton class="h-9 w-56" />
      <Skeleton class="h-40 w-full" />
    </div>
  );
}

function NotFound() {
  return (
    <Centered>
      <EmptyState
        title="Page not found"
        description="No page of Kaiba has this address."
        action={<Button onClick={() => navigate("/")}>Go to the dashboard</Button>}
      />
    </Centered>
  );
}

/** Also shown when a view cannot be loaded, for example right after a new version was deployed. */
function ViewCrashed(props: { error: unknown; reset: () => void }) {
  console.error(props.error);
  // The rest of Kaiba still works, so another page gets a new chance.
  createEffect(on(currentPath, () => props.reset(), { defer: true }));
  return (
    <Centered>
      <EmptyState
        role="alert"
        icon={<IconAlert size={24} />}
        title="This page failed"
        description={String(props.error)}
        action={<Button onClick={() => window.location.reload()}>Reload</Button>}
      />
    </Centered>
  );
}
