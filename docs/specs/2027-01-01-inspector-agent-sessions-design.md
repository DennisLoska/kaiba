# Inspector agent sessions

`auto-approve: true` ("auto-approve: true", from the assignment of epic #132)

Issue #140, risk tier T3: this page can message and stop live agents.

## Chosen approaches

- **Default session:** a running session wins over a free one, and among the running ones the agent of the node wins over the newest. The issue says "newest running session", but a reviewer in the same worktree is often newer than the agent of the node, and the message would go to the reviewer. Between sessions that fit equally well, the newest one wins.
- **Stopping a turn:** Kaiba starts each CLI in its own process group and signals that group, so the tools of the turn end, too. A signal to the direct child alone can leave the agent running behind a wrapper.
- **Taking a message back:** possible while it waits, through the same route. Otherwise a message that the user regrets could still arrive up to 12 hours later.
- **Images:** the text is rewritten before it is rendered. The kit has no option for it, and an image would be a request to another host.

## Goal

A click on a node leads to the session of its agent: a live Markdown log, what it does and why, and a
composer that talks to exactly that agent. Kaiba stays independent of T3 Code.

## Assumptions and limits

- The server from #137 lists, streams and delivers. A stream polls once per second.
- `held` means that a program has the session open. It does not mean that the agent works.
- A held `when-idle` session gets a message only when its program ends (OpenCode: when its turn ends).
- Kaiba stops only turns that it started, and only where ending the process ends the turn.
- A turn that Kaiba resumes in Claude Code denies every tool that would ask for permission.
- `AgentSession` has no model or role. Only the node knows them, for its own thread.

## Files

| File | Responsibility |
| --- | --- |
| `client/lib/sessions.ts` | HTTP calls and the reconnecting session stream |
| `inspector/Inspector.tsx` | Third tab, default tab, mounts `SessionPanel` |
| `inspector/SessionPanel.tsx` | List query, chosen session, one stream, layout |
| `inspector/SessionPicker.tsx` | Kit `Select`, or plain text for one session |
| `inspector/SessionLog.tsx` | Entries, auto-follow, "Jump to latest" |
| `inspector/SessionComposer.tsx` | Text field, steering, delivery rows, stop dialog |
| `inspector/ContextCard.tsx` | The collapsible card |
| `inspector/session-model.ts` | Pure: default session, merge, image rewrite |
| `inspector/composer-state.ts` | Pure transitions and the module store of drafts |
| `inspector/context.ts` | Pure: the facts of the card |
| `inspector/session.css` | Styles, sheet height on phones |

## Interfaces

    // lib/sessions.ts. Reuses ApiError, createSseParser and sleep.
    export interface SessionApi {
      list(epicId: string, nodeId: string): Promise<AgentSession[]>;
      send(sessionId: string, text: string): Promise<SessionDelivery>;
      interrupt(sessionId: string, deliveryId: string): Promise<SessionDelivery>;
    }
    export function createSessionApi(
      fetcher?: (url: string, init?: RequestInit) => Promise<Response>,
    ): SessionApi;
    export type SessionStreamStatus = "connecting" | "live" | "lost";
    export interface SessionStreamOptions {
      onEntries(update: SessionStreamEvents["session.entries"]): void;
      onState(state: SessionState): void;
      onStatus(status: SessionStreamStatus): void;
      /** A 404, or a stream that ended before its first entries: list the node again. */
      onMissing(): void;
      fetch?: (url: string, init: RequestInit) => Promise<Response>;
      retryMs?: number;
      silenceMs?: number;
    }
    export function openSessionStream(id: string, options: SessionStreamOptions): () => void;

    // session-model.ts
    export const MAX_LOG_ENTRIES = 300; // never below MAX_TAIL_ENTRIES
    export function canHaveAgent(node: EpicNode | undefined): boolean;
    export function defaultSession(sessions: readonly AgentSession[]): AgentSession | undefined;
    export function mergeEntries(
      before: readonly SessionEntry[],
      update: { reset: boolean; entries: readonly SessionEntry[] },
      cap?: number,
    ): SessionEntry[];
    export function withoutImages(markdown: string): string;

    // composer-state.ts
    export interface ComposerState {
      draft: string;
      posting: string | null;
      sent: Readonly<Record<string, string>>; // delivery ID to text
      offered: readonly string[];
      error: string | null;
    }
    export function accept(s: ComposerState, delivery: SessionDelivery): ComposerState;
    export function refuse(s: ComposerState, error: string): ComposerState;
    export function settle(s: ComposerState, all: readonly SessionDelivery[]): ComposerState;
    export function insertSteering(draft: string, text: string): string;

    // context.ts
    export function nodeContext(
      timeline: Timeline, nodeId: string, hazards: readonly Hazard[],
    ): NodeContext | undefined;

`InspectorProps` gets `epicId: string` and `latestHazards: readonly Hazard[]`. `CanvasView` passes
`props.hazards`, because its `hazards()` are those of the replay. `SequenceView` passes its own.

## Data flow

1. A selection without an event opens Session if `canHaveAgent` (issue, scout, architect, or a node
   with a thread), else Overview. A selection with an event opens Events. The choice uses only the
   timeline, so no later answer changes the tab. A second click on the same card changes no tab.
2. `SessionPanel` mounts when Session first shows for a node, and is keyed by that node. Nothing is
   requested before that, or for a node that is missing in `timeline.latest`.
3. `createLiveQuery` loads the list on events of this node, on `epic.changed`, and when the page
   stream returns. While the tab shows, it also loads every 30 seconds.
4. The first list with sessions sets the default. After that only the user changes it.
5. A stream is open only while the inspector is open, Session shows, a session is chosen and the page
   is visible. One effect owns it, so a change closes the old stream first.
6. The stream counts as live after its first entries, not after status 200. `onMissing` loads the list
   again, and the usual backoff retries.
7. `mergeEntries` feeds `createReconciledList(..., "id")`, so unchanged entries keep their DOM.

Default order: not a mention, held or `live`, match type, `live`, newest.

A chosen session that leaves the list stays chosen, with a notice. A silent switch could send a
message to another agent. If the chosen session is free and another one that is not a mention is held,
a line offers that one.

## Layout

With several sessions, the picker describes each one with its match type, state and age. The one with
match type `thread` also gets the role of the node. Nothing is known about the role of the others.

From top to bottom: picker row with a "Details" toggle, context card, log, delivery rows, composer,
button row. Only the log, the open card and the delivery rows (at most 6rem) scroll. The card takes at most 10rem. At 1280x800 the log
keeps at least 200px, also with the card open.

Phones: `.canvas > .inspector` and `.inspector[data-tab="session"]` get
`height: max(16.5rem, min(70%, 100% - 11.5rem))`. Below 45rem of height they get
`calc(100% - 4.5rem)`, and the chosen card is then behind the sheet. On the canvas the height is the
same for all tabs, because the camera places the card before a changed height is measured.

The Session panel is last in the DOM, has `data-panel="session"` and does not scroll itself.

## Log

- User and assistant entries use `Markdown` with `withoutImages`. A tool entry is one monospace line.
- A truncated entry ends with "Cut off here."
- Follows new output within 32px of the end. A `ResizeObserver` keeps the end in sight.
- Its first line always says that older messages may be missing. The server reads at most 1 MB and
  200 entries, and does not say what it left out.

`withoutImages` leaves fenced blocks alone, found with the fence rule of the kit. Elsewhere,
`![alt](url)` becomes the link `[Image: alt](url)`. Any `![` that is left before a later `](` gets a
word joiner (U+2060) between its two characters, so nothing can form an image.

## Context card

Always the live state (`timeline.latest`, `latestHazards`). Collapsed at first on phones.

| Fact | Source |
| --- | --- |
| Agent | Provider of the session. Role and model of the node only for match type `thread`, or if there is no session. |
| State | Status of the node, and the state of the session |
| Place | Epic with link, wave, "Follows" (incoming `feeds`), "Depends on" (`depends_on`, `gates`) |
| Now | Held or sending, not a mention: latest tool line with its time. Else `activity`, else last event |
| Why | Title and link of the node. Epic goal if the node has no link. |
| Waits on | Incoming `depends_on` and `gates` nodes that are not passed, merged or skipped; open hazards; pending CI; council without a verdict; open PR |

A failed dependency is still waited on. The contract has no parent field, so the epic is shown as the
parent and "Follows" names the node before. A finished node has no "Waits on".

## Composer

- Enter sends, Shift+Enter breaks the line. With `(pointer: coarse)` Enter breaks the line.
  Ctrl+Enter and Cmd+Enter always send. Nothing is sent while `isComposing`.
- Never focused by itself, except after a steering button. Text is 16px on phones.
- While a request runs, the field is read-only and a second send does nothing.
- 202 stores the text under the delivery ID and clears the draft. Any failure keeps the draft.
- A `failed` delivery puts its text back once if the draft is empty, else it is offered. `settle` runs
  after each state and after each 202, because the state can arrive before the 202.
- Drafts live in memory per session. A reload loses them, and the text of a later failure.
- Send and the steering buttons use `aria-disabled`. A disabled button would lose the focus to the
  body, where the next letters are canvas keys.
- Escape in the field prevents the default and focuses the inspector. The next one closes it.

Shown rows: every queued, sending or offered delivery, and the latest one. Each has the first line of
its text if this page still knows it.

Mention-only sessions: reading works. Sending and steering need "Use this agent" or a choice in the
picker. This lasts until the node changes.

## Copy

| Where | Text |
| --- | --- |
| Tabs | Session / Overview / Events (n) |
| Session state | Working on your message / In use / Free / State unknown |
| "In use" title | A program has this session open. It may be working or waiting. |
| Match types | This node's agent / Same worktree / Same branch / Only mentions this node |
| No session | No agent session found for this node. |
| Node gone | This node no longer exists in the epic. |
| List failed | The sessions could not be loaded. [Try again] |
| Left the list | This session is no longer listed for this node. |
| Other one held | Another session of this node is in use. [Show it] |
| Stream | Connecting / Connection lost. Trying again. |
| Empty log | No messages yet. |
| First log line | Older messages may be missing here. |
| Log button | Jump to latest |
| Replay hint | This is live. The canvas shows an earlier moment. |
| Field | Message to {provider} |
| `live` | The agent gets this at once. |
| Free | Kaiba resumes the session with this message. |
| Held | Waits until the other program closes this session. It does not reach the running turn. |
| Held, with thread | The line above, and the link "Open thread" |
| Sending | Waits until the current turn ends. |
| Mention | This session only mentions the node. [Use this agent] |
| Delivery | Waiting / Working on it / Delivered / Failed: {error} / Stopped |
| Offered text | [Put it back] [Discard] |
| Network failure | No answer from Kaiba. The message may have arrived. Check the log before you send it again. |
| 404 | Kaiba has restarted. Send it again. |
| Too long | {n} of 8,000 characters |
| Buttons | Nudge / Unblock / Pivot / Stop turn / Send / Withdraw |
| Nudge | Say in two sentences what you are doing and what blocks you. Then continue with the next step. |
| Unblock | You are unblocked. This is the decision you were waiting for: |
| Pivot | Change of plan. Drop the current approach and do this instead: |
| Dialog title | Stop this turn? |
| Dialog text | The agent ends what it is doing. Changes that it already made stay. |
| Dialog, one waiting | 1 more message waits. Kaiba sends it right after this. |
| Dialog, more waiting | {n} more messages wait. Kaiba sends the next one right after this. |
| Dialog buttons | Keep running / Stop turn |
| Stale stop | This turn has already ended. |

Other errors of the server (403, 409, 429) are shown as they are. Steering text is added after an
existing draft, and not a second time if the draft already ends with it.

## Server change

- `AgentSession.held: boolean | null`.
- `DeliveryStatus` gets `stopped`.
- `SessionState.interrupt: { deliveryId: string | null; reason: string | null }`. One of them is null.
- `POST /api/sessions/:id/interrupt` takes `{ "deliveryId": string }` and answers 202 with
  `{ delivery }`. 400 for a bad body, 404 for an unknown session, 409 if the delivery neither waits nor
  runs, is already stopping, or cannot be stopped.
- `SessionAdapter.noInterrupt?: string` says why ending the process does not end the turn. OpenCode
  and T3 Code set it.
- `DeliveryQueue`: one `AbortController` per item, combined with the stop signal of the queue.
  - A waiting item is removed and becomes `stopped`. The pump checks the item after every `await`.
  - A sending item is aborted. It stays `sending` until `send` settles, and then becomes `stopped`.
    This check comes before `NotReadyError`, which would queue it again.
  - A stop of Kaiba itself still gives `failed`.
- `runCli` starts Claude Code, Codex and Antigravity with `detached: true` and signals their group. It
  still waits for `close`, and then kills what is left of a stopped group. OpenCode and T3 Code get the
  signal as before, so a shared service of theirs never does.

| Reason | Text |
| --- | --- |
| Stopping | Kaiba is stopping this turn |
| OpenCode | OpenCode runs this turn in its own service, so Kaiba cannot stop it |
| T3 Code | T3 Code runs this turn. Stop it there. |
| Held by another program | Another program runs this session. Stop it there. |
| Nothing runs | No turn from Kaiba is running |

## Security

- The new route is one more exact entry in `ALLOWED_WRITES`. Origin, JSON and operator rules apply.
- A client names a delivery, never a process. Kaiba signals only groups that it started.
- The dialog keeps the delivery ID from when it opened, so it cannot stop the next turn.
- The kit renders raw HTML as text and links only http, https and mailto. The CSP stays unchanged.
- Agent text is untrusted. It never fills the composer or starts an action.
- The client enforces the mention rule. The server does not.

## Accessibility

- The log is a focusable region named "Session log", without live announcements. Delivery rows and
  errors are a polite status.
- Every state has a word. A blocked button names its reason with `aria-describedby`.
- The dialog starts on "Keep running" and returns the focus to its button.
- Targets are 44px on phones. New motion stops with reduced motion.

## Testing

Unit (`tests/client/inspector/**`): default order including T3 plus native and reviewer in the
worktree; merge with replace, reset and cap; `withoutImages` with nested brackets, `!![`, empty alt,
fences and `vec![`; composer transitions including a failure before the 202; context with a failed
dependency; stream with a 404, an end before the first entries, silence and close.

Server: withdraw a waiting item, also during `isHeld`; stop a turn and then send the next; 409 for a
stale ID; no requeue after a stop; a group kill that ends a grandchild; both provider reasons; `held`
in the list; the guard tests also for `/interrupt`.

`e2e/session.e2e.ts` replaces `fetch` for the session paths with a stream that the test controls. One
test sends over real HTTP to the fixture server. Cases: default tab, picker, live entries, follow and
jump, each send mode, failure keeps the draft, mention, steering, stop and withdraw, Escape twice,
canvas keys while typing, no `<img>` and no request, only one stream, log height at 1280x800 and phone.

Existing assertions that change:

| Test | Change and reason |
| --- | --- |
| canvas: room on a short phone | Open Overview first. It is no longer the default. |
| canvas: a click never moves an event | The next card opens Session. Three panels, so `[0, 0, 0]`. |
| canvas: nothing scrolls sideways | Open Overview for "Work", and check Session too. |
| canvas: a click opens everything | Open Overview before the role queries. |
| canvas: imported epic, unsafe address | Same. Otherwise the zero counts would prove nothing. |
| canvas: links keep the focus | Open Overview, and count links only in that panel. |
| sequence: event without a node | Three tabs instead of two. |

## Out of scope

Tool output, attachments, approving permissions, starting agents, stopping other programs, a chat with
the coordinator, saved drafts, and an ID that makes a repeated send safe.
