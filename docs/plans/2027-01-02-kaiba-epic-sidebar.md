# Plan: issue #241

Spec: `docs/specs/2027-01-02-kaiba-epic-sidebar-design.md`. Issue: `gh issue view 241`. Working dir: `kaiba/`. Paths below are relative to `kaiba/`.

## Rules for every task

- No emdash anywhere. No new packages. Never `rm -r`. Delete files with `git rm <exact path>`.
- Do NOT edit: composer files (`*Composer*`, `composer.css`), `chat/WorldCard.tsx`, `world/`, `chat/rich-text*`, `chat/voice/`, `server/`.
- Match the code style: SolidJS, short doc comments in plain words, `@pelen/kit/ui`, `press` class for press feedback, `motion-safe:` or `prefers-reduced-motion` for motion, 44px touch targets below 48rem.
- Commands: `bun test`, `bun run typecheck`, `bun run build`. Wrap tests and builds: `/home/dennis/work/kaiba/bin/epic-gate run --class <unit|build> --owner child:241 --epic dennisloska-kaiba-238 -- <cmd>`.
- Commit on the current branch `feat/epic-sidebar-usability`. Never push.

## Task 1: pure logic (red tests by tester, then green)

- `src/client/lib/route.ts`
  - `movedTo("/epics/<id>/chat")` (also with a trailing slash) returns `nodeChatPath(id, ORCHESTRATOR)`. `/chat` stays `undefined` (the shell sends it to the selected epic).
  - `movedTo("/chat/<id>/<node>")` is unchanged.
  - `sameView(route, id)` returns `nodeChatPath(id, ORCHESTRATOR)` for every chat route (`chat`, `epic-chat`, any `node-chat`).
  - `knownAddress("/epics/<id>/chat")` then returns the orchestrator chat (it uses `movedTo`).
- New `src/client/lib/keys.ts`:
  ```ts
  export interface KeyPress { key: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; repeat?: boolean }
  export type Motion = "down" | "up" | "first" | "last" | "half-down" | "half-up" | "collapse" | "expand";
  /** Keeps the first "g" of "gg". `undefined`: not a motion. "pending": the first g. */
  export function createMotions(now: () => number = Date.now): (press: KeyPress) => Motion | "pending" | undefined;
  // j, ArrowDown, Ctrl+N: down. k, ArrowUp, Ctrl+P: up. h, ArrowLeft: collapse. l, ArrowRight: expand.
  // "G" (with shift): last. "g" then "g" within 800 ms: first; any other key in between cancels. Ctrl+D: half-down. Ctrl+U: half-up.
  // Any meta or alt: undefined. Ctrl with any other key: undefined. Shift with h j k l: undefined.
  export type Shortcut = "fullscreen" | "help" | "sidebar";
  export function shortcutOf(press: KeyPress): Shortcut | undefined;
  // "f" without any modifier: fullscreen. "?" (shift allowed): help. "e" without modifiers: sidebar. repeat: undefined.
  /** Where a motion leads in a list of `count` rows, from `at` (-1: nowhere yet). `page` is the rows of half a page. */
  export function moveIn(motion: Motion, at: number, count: number, page: number): number | undefined;
  // down/up/half-*: clamped. From -1: down, half-down and first give 0; up, half-up and last give count-1. count 0, collapse, expand: undefined.
  ```
  Also DOM helpers in the same file (no unit tests, `bun test` has no DOM): `isTyping(target: EventTarget | null): boolean` = contenteditable, or `closest('input, textarea, select, dialog, [role="dialog"], [role="menu"], [role="listbox"], [role="combobox"], [role="textbox"]')`.
- New `src/client/kaiba/expanded.ts` (same pattern as `dashboard/open.ts`, key `kaiba:epics:agents`):
  ```ts
  export interface Expanded { epics: Readonly<Record<string, boolean>>; /** Epics whose done agents are in sight. */ done: ReadonlySet<string> }
  export function loadExpanded(store: Store | undefined): Expanded; // broken data: {epics: {}, done: new Set()}; only boolean values and string IDs
  export function saveExpanded(store: Store | undefined, value: Expanded): void; // swallows a full storage
  ```
  `Store` is from `../canvas/storage.ts`.
- `src/client/chat/conversations.ts`: `AgentRow` gets `provider: SessionProvider | null` = `observed.thread?.host ?? null`, orchestrator `coordinator?.host ?? null`. Remove `matchesSearch` and its tests (only `ChatList` used it).

## Task 2: sidebar (`src/client/kaiba/`)

- New `Fold.tsx`: `<div class="fold" data-open={open ? "" : undefined} attr:inert={open ? undefined : ""}><div class="fold-body">{children}</div></div>`. CSS in `kaiba.css`: grid-template-rows 0fr to 1fr, `visibility` hidden when closed, transition only under `prefers-reduced-motion: no-preference`, with `@starting-style` so a fold that mounts open also grows.
- New `new-epic.ts`: `export interface NewEpicHook { onNewEpic: () => void; /** The `li` of a draft. */ draft?: () => JSX.Element }`, `export const NewEpicContext = createContext<NewEpicHook>()`. Nobody provides it yet.
- `EpicNav.tsx`:
  - Header: "Epics", then the keyboard hint button (ghost icon, `Keyboard` icon from lucide, label "Keyboard shortcuts", `title` "Keyboard shortcuts (?)", hidden for `(pointer: coarse)` by CSS), the plus button "New epic" only with `useContext(NewEpicContext)`, then `props.aside`.
  - Body: a scrolling area with the epics in progress (`ul aria-label="In progress"`, with `hook?.draft` as its first item). Below it, outside that scroll area, `.done-section`: the header button (class `epic-fold`, `aria-expanded`, text "Done N", `data-stop`), then `ul aria-label="Done"` with its own scrolling. CSS: section `flex: 0 1 auto; max-height: 60%; min-height: 0; display:flex; flex-direction:column; border-top`. The active area is `flex: 1 1 0; min-height: 0`. Each done `li` is a `Fold` open when the group is open or the epic is selected. Do not render the rows before the group was opened once, apart from the selected one (a `createMemo((before) => before || isOpen(), false)`).
  - Keep the stored key `kaiba:epics:done` and the rule that the selected done epic stays in sight.
  - Epic entry = a row `div.epic-row` with an `AppLink` (`data-stop`, `data-epic-link={id}`, `aria-current="page"` when selected, `title`) holding color bar, `<ProjectIcon epicId={id} repo={repo} url={icon_url} size={22} />` (not decorative), the title with `line-clamp-2` (no repo line), and at the right the done/total count and the attention icon as today; then a chevron `button` (`aria-expanded`, `aria-controls` only while open, `aria-label={"Agents of " + title}`). Below, a `Fold` with the agents, mounted once it was expanded.
  - Link click: if its href is `currentPath()`, only toggle the agents (no `onPick`). Else expand and call `onPick`. The href stays `sameView(parseRoute(currentPath()), id)`.
  - Expansion state: module-level signal from `loadExpanded(browserStore())`, saved on change (as `dashboard/EpicList.tsx` does with `open`). An effect on `selected()`: if `epics[selected] === undefined`, set true. An effect on the current node chat (`on(..., { defer: true })`): set its epic true.
- New `EpicAgents.tsx`: loads `createLiveQuery(() => api.epic(id), aboutEpic(id))`, rows from `orchestratorRow` and `agentRows` via `createReconciledList` (as `chat/ChatList.tsx` does now; move that logic here). `ul aria-label={"Agents of " + title}`: orchestrator first (its name shown as "Orchestrator", `title` = its thread name), then rows with phase != done, then the "Done N" disclosure (`data-stop`, `aria-expanded`), whose rows are in a `Fold` (rendered after first open; the current agent stays in sight while closed). Loading: a `Skeleton`. Error: "This epic could not be loaded." No agents: "No other agent has begun yet."
  - Agent row: `AppLink` to `nodeChatPath`, `data-stop`, `data-agent`, `data-phase`, `aria-current="page"` when `currentPath()` is it, `press`, `onClick={onPick}`. Content: `<AgentDot phase>` , `<ProviderIcon provider={row.provider} size={14} />` or an empty 14px slot, name (truncate), second line: role (omit for the orchestrator) · ref · the word (`row.word`, or the phase label when `needsAttention` or working/waiting) and the elapsed time as today in `ChatList`'s `AgentLink`. The phase label is always in the accessible name (sr-only when not visible). min-height 2.5rem, 2.75rem below 48rem. Indent under the epic with a thin guide line tinted with `epicColor(id)`.
- Keys on the `nav` (`onKeyDown`): ignore `defaultPrevented` and `isTyping`. Stops = `[data-stop]` inside the nav that are not in `.fold:not([data-open])`, in DOM order. Use `createMotions` and `moveIn`; half page = `max(1, floor(nav.clientHeight / 2 / rowHeight))`. Move with `focus()` then `scrollIntoView({ block: "nearest" })`, and `preventDefault`. On a chevron, count from the row of its epic. `collapse`: on an expanded epic row or done header: close it; on an agent row or nested done button: focus the row of its epic. `expand`: on a collapsed row or header: open; on an open one: move down.
- `KaibaPage.tsx`: remove "Ask the assistant". View "chat" with a node: `ChatPage`. View "chat" without an epic: `EmptyState` title "No chats yet", description "Every chat belongs to an epic. It appears here as soon as an agent starts one.", a button "Look at the world". Without epics on `/`: keep "No epics yet" with only "Look at the world". Add a plus button "New epic" to both only with the hook.
- `ViewBar.tsx`: the Chat segment leads to `nodeChatPath(id, ORCHESTRATOR)` and is current on every node chat. Right slot `div.view-bar-end` (grid-column 3, justify-self end) with `<WorldCard />` (import from `../chat/WorldCard.tsx`, do not edit it), always shown, also without an epic. CSS hides `.world-button-name` there and makes it a square ghost icon button (2.25rem, 2.75rem below 48rem). The existing orchestrator link: keep from 48rem, hide below it (the Chat segment is the same chat). Over the floating canvas bar (`@container kaiba-view (width >= 54rem)`), give the button a popover background and shadow like the toggle, and move `.kaiba-view[data-view="canvas"] .canvas-tabs` left (`right: 3.75rem`) so they do not overlap.
- `kaiba.css`: remove every `.listen-button` rule and the paddings that depend on `:has(.listen-button)`. Make the rows tactile: hover, press (`press`), inset focus ring, and `[aria-current]` with accent background.

## Task 3: chats (`src/client/chat/`, `App.tsx`, `settings/VoiceCard.tsx`, `agent-chat/SessionMenu.tsx`)

- `git rm src/client/chat/ChatList.tsx src/client/chat/ChatFrame.tsx`. Remove their CSS from `chat.css` (`.chat-list`, `.chat-row`, `.chat-fold`, `.chat-epic`, `.chat-side`, `.world-button-name` container rule) and anything else that becomes unused. Keep `.assistant-*`, `.agent-dot`, `.chat-header`, `.chat-page`, `.chat-main`.
- `ChatHost.tsx`: only `VoiceSetup`, `Toaster`, and, only on `page() === "node-chat"`, the hidden `FloatingVadButton` in `ChatSettingsProvider` (it holds the keyboard shortcut; `hidden`, no `listen-button` class).
- `ChatProvider.tsx`: remove the drawer (`isOpen`, `close`), `saved`, `openChat`, `loadSaved`, `canListen` uses. Add `attach: () => () => void`: counts the mounted assistant views; `isShown = count > 0`. `AssistantChat` calls `onMount(() => onCleanup(attach()))`. Loading and the assistant's voice target depend on `isShown`; `reveal` does nothing; leaving (count 0) gives up the microphone for `ASSISTANT` (the cleanup of the `canSpeak` effect does). Keep `page()` (`"chat" | "node-chat" | undefined`) and `isCovering` (always false now, `AgentComposer` asks).
- `preferences.ts`: remove `canListen` and the `LISTEN_KEY` migration, if no other user. `settings/VoiceCard.tsx`: drop the `floatingButton` field and its two sentences ("The floating button ... pause.").
- `ChatPage.tsx`: only the node chat (no header "Assistant", no list, no `WorldCard`, no `listButton`, no `threadUrl`). `onLeave` of `AgentChat` focuses the sidebar: `document.querySelector<HTMLElement>('.epic-sidebar [data-agent][aria-current="page"], .epic-sidebar [data-epic-link][aria-current="page"]')?.focus()`. `NoOrchestrator` has no link: with a known URL, title "Kaiba cannot read this chat", description "The orchestrator of this epic runs in T3 Code, and Kaiba finds no session of it. Open T3 Code on your computer to talk to it." `Unknown` buttons still lead to `CHAT_PATH`.
- `agent-chat/SessionMenu.tsx`: show "Open thread" only for an `https:` address.
- `App.tsx`: keep `Shell`'s redirect (it now reaches the orchestrator chat via `sameView`). Add the global keys (Task 4).

## Task 4: epics page, keys, icons, canvas

- `dashboard/EpicCard.tsx`: replace `RepoLogo` with `<ProjectIcon epicId repo url={icon_url} size={36} decorative class="mt-0.5" />`. Replace `OrchestratorButton` with `div role="group" aria-label={"Open " + epic_id}` holding two ghost icon buttons (2rem, 2.75rem below 48rem): link "Orchestrator of <id>" (`Bot`, to `nodeChatPath(id, ORCHESTRATOR)`, `title` "Orchestrator chat"), disabled when `safeHref(orchestrator_url)` is undefined; link "Summary of <id>" (`FileText`, `epicPath(id, "summary")`, `title` "Summary"), disabled when `!has_summary`. A disabled one is a focusable `button aria-disabled="true"` with `title` and `aria-describedby` giving the reason ("No agent is known to run this epic", "No summary published yet"). No T3 Code link. In the expanded details remove the "Chat" and "Summary" links (they are the two buttons now), keep the rest.
- `dashboard/EpicList.tsx`: vim keys while mounted (`window` keydown; only when focus is `document.body` or inside the "Epics" region; not when `isTyping`, `defaultPrevented`, or a modal is open: `isBehindModal` of `canvas/keys.ts`). Stops: each `article[data-epic]` (give it `tabindex="-1"` and a visible `focus-visible` inset ring) and the "Done" header button (`data-stop`). j/k etc. with `createMotions`/`moveIn`, from a control inside a card count from that card. `expand`/`collapse` open and close the focused card (or the Done group). Enter with the focus on the card itself (event target is the article) opens the epic's canvas (`navigate(epicPath(id, "canvas"))`). The existing focus restore must give a focused card its focus back (control index -1 means the card).
  Add the keyboard hint button to the filter row (hidden for `(pointer: coarse)`).
- New `kaiba/Shortcuts.tsx`: a signal `isHelpOpen` with `showShortcuts()`, `ShortcutsButton` (used in the sidebar and the epics page), and `GlobalKeys` (rendered once in `App.tsx`'s `Shell`): window keydown, ignore `defaultPrevented`, `isTyping`, modal open; `shortcutOf`: `fullscreen` toggles `document.documentElement.requestFullscreen()` / `document.exitFullscreen()` (catch and ignore rejections); `help` opens the dialog; `sidebar` focuses the current row in `.epic-sidebar` (or opens the sheet on a phone by clicking the "Epics" button of the view bar), nothing on other pages. `preventDefault` only when it acts. The dialog (`Dialog`, `DialogContent`, `DialogHeader`, `DialogTitle` "Keyboard shortcuts") lists in two groups, with `<kbd>`: Lists: j/k or Ctrl+N/P move; h/l collapse, expand; Enter open; gg/G first, last; Ctrl+D/U half a page. Anywhere: e go to the epics; f full screen; Esc leave the message field; ? this list.
- `canvas/CanvasView.tsx`: remove `f: showAll` from the key map (keep `F`), and change the hint text "F fits" to "Shift+F fits". `canvas/SettingsPanel.tsx`: render `{props.replay}` between the "View" and "Status" groups and update the comment of the `replay` prop.
- `lib/project-icon.css` and `lib/provider-icon.css`: `@layer properties, theme, base, components, utilities;`.
- `README.md` (repo root): update the Kaiba/Chat sections (sidebar, chats belong to epics, World button, keys, no floating button or assistant view).

## Task 5: e2e (separate dispatch)
