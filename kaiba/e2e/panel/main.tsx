import { initTheme } from "@pelen/kit/themes";
import { lazy, Show, Suspense } from "solid-js";
import { render } from "solid-js/web";
import { EpicsProvider } from "../../src/client/lib/epics.tsx";
import { LiveProvider } from "../../src/client/lib/live.tsx";
import { currentPath } from "../../src/client/lib/navigation.ts";
import { WORLD_PATH } from "../../src/client/lib/route.ts";
import { HostProvider } from "../../src/client/resources/host.tsx";
import { isWorldPanelOpen, setWorldPanelOpen, WorldPanel } from "../../src/client/world-panel/index.tsx";
import "../../src/styles.css";

// The world panel over a page of text. Its real places, the chat page and the canvas, have tests of their
// own, and each of them has more on it that can change.

const WorldView = lazy(() => import("../../src/client/world/WorldView.tsx"));

function Stage() {
  return (
    <main class="relative min-h-dvh p-4">
      <div class="flex gap-3">
        <button
          type="button"
          aria-pressed={isWorldPanelOpen()}
          onClick={() => setWorldPanelOpen(!isWorldPanelOpen())}
          class="press shrink-0 h-11 rounded-md border border-border bg-card px-4 text-sm font-medium"
        >
          World panel
        </button>
        {/* Above the panel, so it is free on a phone, too. */}
        <input aria-label="Message" class="h-11 w-48 min-w-0 rounded-md border border-border bg-card px-3 text-base" />
      </div>
      <p class="mt-4 max-w-prose text-sm text-muted-foreground">
        The page below the panel, which neither moves nor gets wider while the panel opens and closes.
      </p>
      <WorldPanel
        open={isWorldPanelOpen()}
        onClose={() => setWorldPanelOpen(false)}
        class="absolute top-20 right-4 z-20"
      />
    </main>
  );
}

const root = document.getElementById("root");
if (!root) throw new Error("#root element not found");
initTheme();
render(
  () => (
    <LiveProvider>
      <EpicsProvider>
        <HostProvider>
          <Show when={currentPath() === WORLD_PATH} fallback={<Stage />}>
            <Suspense>
              <WorldView />
            </Suspense>
          </Show>
        </HostProvider>
      </EpicsProvider>
    </LiveProvider>
  ),
  root,
);
