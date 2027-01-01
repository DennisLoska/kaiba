import {
  AppShell,
  Button,
  buttonVariants,
  cn,
  EmptyState,
  IconAlert,
  type NavItem,
  type ShellLinkProps,
  Skeleton,
  ThemeSwitcher,
} from "@pelen/kit/ui";
import Globe from "lucide-solid/icons/globe";
import LayoutDashboard from "lucide-solid/icons/layout-dashboard";
import MessageCircle from "lucide-solid/icons/message-circle";
import Settings from "lucide-solid/icons/settings";
import {
  createComputed,
  createEffect,
  createMemo,
  ErrorBoundary,
  lazy,
  Match,
  on,
  type ParentProps,
  Show,
  splitProps,
  Suspense,
  Switch,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { ChatProvider } from "./chat/ChatProvider.tsx";
import { EpicSwitcher } from "./EpicSwitcher.tsx";
import { LiveBadge } from "./LiveBadge.tsx";
import { EpicsProvider, useEpics } from "./lib/epics.tsx";
import { LiveProvider } from "./lib/live.tsx";
import { AppLink, currentPath, currentSearch, navigate } from "./lib/navigation.ts";
import { CHAT_PATH, epicPath, movedTo, parseRoute, type Route, SETTINGS_PATH, WORLD_PATH } from "./lib/route.ts";
import { HostStrip } from "./resources/HostStrip.tsx";
import { HostProvider } from "./resources/host.tsx";
import { EPIC_VIEW_TABS } from "./ui.tsx";

const DashboardView = lazy(() => import("./dashboard/DashboardView.tsx"));
const WorldView = lazy(() => import("./world/WorldView.tsx"));
const SettingsView = lazy(() => import("./settings/SettingsView.tsx"));
const AssistantPage = lazy(() => import("./chat/ChatPage.tsx").then((page) => ({ default: page.AssistantPage })));
const NodeChatPage = lazy(() => import("./chat/ChatPage.tsx").then((page) => ({ default: page.NodeChatPage })));
const ChatHost = lazy(() => import("./chat/ChatHost.tsx"));
/** Each view gets a new instance per epic, so `epicId` never changes while it is mounted. */
const EPIC_VIEW_COMPONENTS = {
  canvas: lazy(() => import("./canvas/CanvasView.tsx")),
  sequence: lazy(() => import("./sequence/SequenceView.tsx")),
  summary: lazy(() => import("./summary/SummaryView.tsx")),
};
/**
 * The address of a tab that has no epic to lead to. No link gets it, see `TabLink`. It has no slash, so it
 * is never the path of the page. The kit reads "#" as "/", and drops an item with an empty address.
 */
const NOWHERE = "no-epic";
const PAGE_TITLES: Partial<Record<Route["name"], string>> = {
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
  // First, so nothing below ever sees the old address.
  createComputed(() => {
    const target = movedTo(currentPath());
    if (target) navigate(`${target}${currentSearch()}`, { replace: true });
  });
  const route = createMemo(() => parseRoute(currentPath()));
  const epic = () => {
    const current = route();
    return current.name === "epic" ? current : undefined;
  };
  const epicId = createMemo(() => epic()?.epicId);
  const nodeChat = () => {
    const current = route();
    return current.name === "node-chat" ? current : undefined;
  };
  const { selected } = useEpics();
  // The items never change, only what they say, so a tab keeps the focus when the epic changes.
  const nav: NavItem[] = [
    { href: "/", label: "Dashboard", icon: LayoutDashboard, match: "exact" },
    { href: WORLD_PATH, label: "World", icon: Globe, match: "exact" },
    { href: CHAT_PATH, label: "Chat", icon: MessageCircle },
    ...EPIC_VIEW_TABS.map(({ view, label, icon }) => ({
      get href() {
        const id = selected();
        return id === undefined ? NOWHERE : epicPath(id, view);
      },
      label,
      icon,
      match: "exact" as const,
    })),
  ];

  createEffect(() => {
    const tab = EPIC_VIEW_TABS.find(({ view }) => view === epic()?.view);
    const chat = nodeChat();
    if (tab) document.title = `${tab.label} · ${epicId()} · Kaiba`;
    else if (chat) document.title = `Chat · ${chat.nodeId} · ${chat.epicId} · Kaiba`;
    else document.title = PAGE_TITLES[route().name] ?? "Kaiba";
  });

  return (
    <AppShell
      layout="header"
      navVariant="tabs"
      mobileNav="bottom-bar"
      class="horizon kaiba-shell"
      // The canvas and the chats fill the space between the bars. Every other page scrolls.
      fillViewport={epic()?.view === "canvas" || route().name === "chat" || nodeChat() !== undefined}
      currentPath={currentPath()}
      link={TabLink}
      nav={nav}
      brand={
        <div class="flex min-w-0 items-center gap-2 lg:gap-2.5">
          <Brand />
          <EpicSwitcher class="w-56 2xl:w-72" />
        </div>
      }
      statusStrip={
        <div class="@max-[78rem]/header:hidden">
          <HostStrip />
        </div>
      }
      headerActions={
        <>
          <LiveBadge />
          <SettingsLink />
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
            <Match when={route().name === "world"}>
              <WorldView />
            </Match>
            <Match when={route().name === "settings"}>
              <SettingsView />
            </Match>
            <Match when={route().name === "chat"}>
              <AssistantPage />
            </Match>
            <Match when={nodeChat()} keyed>
              {({ epicId, nodeId }) => <NodeChatPage epicId={epicId} nodeId={nodeId} />}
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
  );
}

/** A tab. Without an epic it stays in its place, but is no link that one could follow or focus. */
function TabLink(props: ShellLinkProps) {
  const [own, link] = splitProps(props, ["href", "onClick"]);
  return (
    <Show
      when={own.href !== NOWHERE}
      fallback={<a {...link} role="link" aria-disabled="true" title="No epic to open" />}
    >
      <AppLink {...link} href={own.href} onClick={own.onClick} />
    </Show>
  );
}

function SettingsLink() {
  return (
    <AppLink
      href={SETTINGS_PATH}
      aria-label="Settings"
      title="Settings"
      aria-current={parseRoute(currentPath()).name === "settings" ? "page" : undefined}
      // Where the header is tight, the room is worth more to the title of the epic.
      class={cn(
        buttonVariants({ variant: "ghost", size: "icon" }),
        "max-md:size-11 max-[24rem]:-mx-2 max-[24rem]:w-8 md:@max-[93rem]/header:-mx-1 aria-[current=page]:bg-accent",
      )}
    >
      <Settings size={16} aria-hidden="true" />
    </AppLink>
  );
}

function Brand() {
  return (
    <AppLink
      href="/"
      class="press inline-flex shrink-0 items-center gap-2 rounded-md tracking-tight focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img src="/favicon.svg" alt="" width="24" height="24" class="size-6" />
      {/* One flex item, so the gap does not split the word. Where it is tight, the icon stands alone. */}
      <span class="max-[30rem]:sr-only md:@max-[63rem]/header:sr-only">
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
