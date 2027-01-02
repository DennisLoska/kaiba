# Kaiba v4: one expandable epic sidebar, chats belong to epics

auto-approve: true ("auto-approve: true" in the assignment). Issue #241, part of epic #238. Risk tier T2.

## Problem

The Kaiba page has two lists (epics and chats), an assistant that is not tied to an epic, and keyboard use needs many Tab presses.

## Design

1. **One sidebar.** An epic row is color bar, round `ProjectIcon`, name, then progress, attention and a chevron. Expanded: orchestrator first, then the agents that are not done, then a nested "Done N" fold. A row of an agent is state dot, `ProviderIcon`, name, and below it role, issue and state. A click opens its chat.
2. **Expansion** is stored per epic in `localStorage`. An epic expands the first time it is selected, and when a chat of one of its agents is opened. A collapsed one stays collapsed over reloads. A click on the row of the current page toggles it.
3. **Done epics** are pinned to the bottom. The header moves up as the rows grow below it, at most 60% of the sidebar, with their own scrolling. The epic of the page stays in sight while the group is closed.
4. **Chats belong to epics.** `/chat` and `/epics/:id/chat` lead to the orchestrator chat. Without an epic, `/chat` is a friendly empty state. The drawer, the floating listen button, `ChatList` and every other way to the assistant are gone. `AssistantChat`, `ChatProvider`, the cards and the composer stay for #244: the provider counts the mounted assistant views.
5. **World** is a ghost icon button at the right of the view bar. Over the graph, the canvas tabs move left for it.
6. **Epic cards** have two ghost icon buttons in one group: orchestrator chat and summary, disabled with a reason when there is none. No "Open in T3 Code" anywhere in the chats: a `t3-thread://` address does not open from a browser.
7. **Keys.** Lists: j/k and Ctrl+N/P move, h/l collapse and expand, Enter opens, gg/G first and last, Ctrl+D/U half a page. Anywhere: f full screen, e to the sidebar, ? the list of shortcuts, Escape leaves the message field. Never while typing, in a dialog or a menu. The canvas keeps Shift+F for "fit", as f is now full screen.
8. **Hooks for #244:** a `NewEpicContext` with `onNewEpic` (the plus button shows only with it) and `draft` (a row above the epics in progress).

## Limits

The observed thread of an agent names the program that runs it (`t3code` for T3 Code), not the model's provider. The real provider needs a server field, which is outside this issue.
