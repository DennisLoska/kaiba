import {
  AppShell,
  Button,
  buttonVariants,
  cn,
  EmptyState,
  IconAlert,
  type NavItem,
  Skeleton,
  ThemeSwitcher,
} from "@pelen/kit/ui";
import Globe from "lucide-solid/icons/globe";
import ListChecks from "lucide-solid/icons/list-checks";
import Settings from "lucide-solid/icons/settings";
import Workflow from "lucide-solid/icons/workflow";
import {
  createComputed,
  createEffect,
  createMemo,
  ErrorBoundary,
  lazy,
  Match,
  on,
  type ParentProps,
  Suspense,
  Switch,
} from "solid-js";
import { ChatProvider } from "./chat/ChatProvider.tsx";
import { KaibaPage, kaibaRoute } from "./kaiba/KaibaPage.tsx";
import { RefreshButton } from "./kaiba/RefreshButton.tsx";
import { GlobalKeys } from "./kaiba/Shortcuts.tsx";
import { LiveBadge } from "./LiveBadge.tsx";
import { EpicsProvider, useEpics } from "./lib/epics.tsx";
import { LiveProvider } from "./lib/live.tsx";
import { AppLink, currentPath, currentSearch, navigate } from "./lib/navigation.ts";
import {
  EPICS_PATH,
  KAIBA_PATH,
  movedTo,
  parseRoute,
  type Route,
  sameView,
  SETTINGS_PATH,
  WORLD_PATH,
} from "./lib/route.ts";
import { HostStrip } from "./resources/HostStrip.tsx";
import { HostProvider } from "./resources/host.tsx";
import { EPIC_VIEW_TABS } from "./ui.tsx";

const DashboardView = lazy(() => import("./dashboard/DashboardView.tsx"));
const WorldView = lazy(() => import("./world/WorldView.tsx"));
const SettingsView = lazy(() => import("./settings/SettingsView.tsx"));
const ChatHost = lazy(() => import("./chat/ChatHost.tsx"));
const navTo = (kaiba: string): NavItem[] => [
  { href: kaiba, label: "Kaiba", icon: Workflow, match: "exact" },
  { href: EPICS_PATH, label: "Epics", icon: ListChecks, match: "exact" },
  { href: WORLD_PATH, label: "World", icon: Globe, match: "exact" },
];
const PAGE_TITLES: Partial<Record<Route["name"], string>> = {
  epics: "Epics · Kaiba",
  world: "World · Kaiba",
  settings: "Settings · Kaiba",
  chat: "Chat · Kaiba",
};

export function App() {
  return (
    <LiveProvider>
      <EpicsProvider>
        <HostProvider>
          <ChatProvider>
            <Shell />
            {/* Kaiba is of use without the chat, so neither its loading nor its failure is in the way. */}
            <ErrorBoundary fallback={(error) => void console.error(error)}>
              <Suspense>
                <ChatHost />
              </Suspense>
            </ErrorBoundary>
          </ChatProvider>
        </HostProvider>
      </EpicsProvider>
    </LiveProvider>
  );
}

function Shell() {
  const { selected } = useEpics();
  // First, so nothing below ever sees the old address.
  createComputed(() => {
    const target = movedTo(currentPath());
    if (target) navigate(`${target}${currentSearch()}`, { replace: true });
  });
  const route = createMemo(() => parseRoute(currentPath()));
  // Both are about the epic at hand, so its address takes their place as soon as somebody knows it.
  createComputed(() => {
    const epicId = selected();
    const { name } = route();
    if (epicId !== undefined && (name === "kaiba" || name === "chat")) navigate(sameView(route(), epicId), { replace: true });
  });
  const kaiba = createMemo(() => kaibaRoute(route()));
  /** Where "/" leads to. Its links go there at once, so another click on them adds nothing to the history. */
  const home = createMemo(() => {
    const epicId = selected();
    return epicId === undefined ? KAIBA_PATH : sameView({ name: "kaiba" }, epicId);
  });
  const nav = createMemo(() => navTo(home()));

  createEffect(() => {
    document.title = titleOf(route());
  });

  return (
    <AppShell
      layout="header"
      navVariant="tabs"
      mobileNav="bottom-bar"
      class="horizon kaiba-shell"
      // Its parts scroll on their own. Every other page scrolls as a whole.
      fillViewport={kaiba() !== undefined}
      // All views of an epic are parts of one page.
      currentPath={kaiba() ? home() : currentPath()}
      link={AppLink}
      nav={nav()}
      brand={<Brand href={home()} />}
      statusStrip={
        <div class="@max-[78rem]/header:hidden">
          <HostStrip />
        </div>
      }
      headerActions={
        <>
          <LiveBadge />
          <RefreshButton />
          <SettingsLink />
          <ThemeSwitcher align="end" />
        </>
      }
    >
      <ErrorBoundary fallback={(error, reset) => <ViewCrashed error={error} reset={reset} />}>
        <Suspense fallback={<ViewLoading />}>
          <Switch fallback={<NotFound />}>
            <Match when={kaiba()}>{(here) => <KaibaPage route={here()} />}</Match>
            <Match when={route().name === "epics"}>
              <DashboardView />
            </Match>
            <Match when={route().name === "world"}>
              <WorldView />
            </Match>
            <Match when={route().name === "settings"}>
              <SettingsView />
            </Match>
          </Switch>
        </Suspense>
      </ErrorBoundary>
      <GlobalKeys />
    </AppShell>
  );
}

function titleOf(route: Route): string {
  switch (route.name) {
    case "epic":
      return `${EPIC_VIEW_TABS.find(({ view }) => view === route.view)?.label} · ${route.epicId} · Kaiba`;
    case "epic-chat":
      return `Chat · ${route.epicId} · Kaiba`;
    case "node-chat":
      return `Chat · ${route.nodeId} · ${route.epicId} · Kaiba`;
    default:
      return PAGE_TITLES[route.name] ?? "Kaiba";
  }
}

function SettingsLink() {
  return (
    <AppLink
      href={SETTINGS_PATH}
      aria-label="Settings"
      title="Settings"
      aria-current={parseRoute(currentPath()).name === "settings" ? "page" : undefined}
      class={cn(
        buttonVariants({ variant: "ghost", size: "icon" }),
        "max-md:size-11 aria-[current=page]:bg-accent",
      )}
    >
      <Settings size={16} aria-hidden="true" />
    </AppLink>
  );
}

function Brand(props: { href: string }) {
  return (
    <AppLink
      href={props.href}
      class="press inline-flex shrink-0 items-center gap-2 rounded-md tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img src="/favicon.svg" alt="" width="24" height="24" class="size-6" />
      {/* One flex item, so the gap does not split the word. Where it is tight, the icon stands alone. */}
      <span class="max-[24rem]:sr-only md:@max-[47rem]/header:sr-only">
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
    <div class="mx-auto w-full max-w-[96rem] space-y-4 px-4 py-6 md:px-6" aria-busy="true">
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
        action={<Button onClick={() => navigate("/")}>Go to Kaiba</Button>}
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
