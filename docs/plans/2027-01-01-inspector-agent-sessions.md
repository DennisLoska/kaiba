# Inspector agent sessions: implementation plan

**Goal:** a click on a node leads to its agent's session: a live log, a context card, and a composer that can send, withdraw and stop.

**Spec (binding):** `docs/specs/2027-01-01-inspector-agent-sessions-design.md`. All copy comes from its "Copy" table, verbatim.

**Risk tier:** T3. **Auto-approved:** `auto-approve: true`.

**Rules for every task**
- Paths are relative to `kaiba/`.
- No em dash, no new packages, no real transcripts.
- Write the listed tests first and see them fail.
- Do not touch `App.tsx`, `ui.tsx`, `styles.css`, `canvas.css` or `lib/{route,navigation,live,stream,epics}`. None of them needs a change.
- For e2e, set `TMPDIR=~/.cache/agent-tmp/inspector-sessions`.

## Order

| Task | Content | Needs | Can run at the same time as |
| --- | --- | --- | --- |
| 1 | Server, shared types, fixture server | - | nothing (it changes the shared types) |
| 2 | `lib/sessions.ts`, `session-model.ts` | 1 | 3 |
| 3 | `composer-state.ts`, `context.ts` | 1 | 2 |
| 4 | UI and wiring | 2, 3 | nothing |
| 5 | e2e | 4 | nothing (drafting `session.e2e.ts` can overlap with 4) |

Tasks 2 and 3 share no file. If they share a checkout, each commits only its own paths. The existing canvas and sequence e2e assertions are red between the commits of tasks 4 and 5.

---

## Task 1: Server

**Goal:** `held` in the list, withdraw and stop through one guarded route, and a stop that ends the whole process group.

**Files**
- `src/shared/sessions.ts`, `server/app.ts`, `server/security.ts`
- `server/sessions/{adapter,delivery,processes,service,opencode,t3code}.ts`
- `e2e/fixture-server.ts`
- `tests/server/security.test.ts`
- `tests/server/sessions/{delivery,adapters,routes,service,fixture-server}.test.ts`

**Produces**

```ts
// src/shared/sessions.ts (also document the route in the header comment)
interface AgentSession { /* ... */ held: boolean | null }
type DeliveryStatus = "queued" | "sending" | "delivered" | "failed" | "stopped";
interface SessionState { /* ... */ interrupt: { deliveryId: string | null; reason: string | null } }
interface InterruptRequest { deliveryId: string }
interface InterruptResponse { delivery: SessionDelivery }

// adapter.ts
interface SessionAdapter { /* ... */ readonly noInterrupt?: string }

// delivery.ts
type InterruptResult = { delivery: SessionDelivery } | { refusal: string };
DeliveryQueue.interrupt(key: string, deliveryId: string): InterruptResult;
DeliveryQueue.interruptOf(key: string, adapter: SessionAdapter, held: boolean | null): SessionState["interrupt"];

// service.ts
SessionService.interrupt(id: string, deliveryId: string): InterruptResult;
```

### Tests first

`delivery.test.ts`:
1. Withdraw a waiting item while held. The result has status `stopped`. After `held = false` only the other message is in `state.sent`.
2. Withdraw during `isHeld`: block `isHeld` on a promise, withdraw, then resolve it with `false`. `sent` stays `[]` and the status is `stopped`. Repeat with `sendMode` blocked and resolving to `unsupported`: still `stopped`, never `failed`.
3. Stop the running turn (`send` rejects on abort). The status stays `sending` until the rejection, then becomes `stopped`. The next message is then `delivered`.
4. `send` rejects with `NotReadyError` after the abort: `stopped`, and it is not sent again.
5. A second interrupt while stopping refuses with "Kaiba is stopping this turn". A finished or unknown ID refuses with "This turn has already ended".
6. With `noInterrupt` set, a sending item is refused with that text, but a waiting one can still be withdrawn.
7. One item sends while 12 waiting ones are withdrawn. The sending item is still in `list()`, and `list()` is in the order of `add`.
8. While one item sends, withdraw another, then let `send` reject with `NotReadyError`. The sending item is queued again and the withdrawn one stays `stopped`.
9. The existing test "stop ends the running turn" still gives `["failed", "queued"]`.

`adapters.test.ts` (`runCli`):
10. The script `sleep 30 & echo $! > pid; wait` is aborted once `pid` has content. `runCli` rejects, and `process.kill(pid, 0)` soon throws (use `until`).
11. The same with a quiet child that ignores SIGTERM: `(trap "" TERM; exec sleep 30) >/dev/null 2>&1 & echo $! > pid; wait`.
12. `createOpenCodeAdapter(...).noInterrupt` and `createT3CodeAdapter(...).noInterrupt` have the two texts of the spec. Claude Code, Codex and Antigravity have none.

`routes.test.ts` (give `start` a second, optional parameter `run`):
13. The list has `held: false` for the Claude session, and `true` once its process runs.
14. Queue behind a held session, then interrupt: 202 with `status: "stopped"`. The same ID again: 409 "This turn has already ended".
15. With a `run` that ends only on abort, the state has `interrupt.deliveryId` equal to the sending ID. After the interrupt the delivery becomes `stopped` and the next message runs.
16. Bodies `""`, `"{"`, `"null"`, `{}`, `{deliveryId: 1}`, `{deliveryId: ""}` give 400. An unknown session gives 404. No Origin gives 403.
17. The idle state has `interrupt: { deliveryId: null, reason: "No turn from Kaiba is running" }`. A held one has "Another program runs this session. Stop it there."

`security.test.ts`: run the allow, 405, Origin, JSON and operator cases for `/messages` and `/interrupt` (`describe.each`). `/interrupts` and `/interrupt/` give 405.

`fixture-server.test.ts`: every session has `held` as a boolean or null, and the first state has `interrupt`.

### Implementation

**`DeliveryQueue`.** `Item` gets `readonly abort = new AbortController()` and `readonly order: number` from a counter. One method replaces the inner `start`:

```ts
#move(lane: Lane, item: Item, status: DeliveryStatus, error: string | null = null): void {
  const at = lane.waiting.indexOf(item);
  if (at !== -1) lane.waiting.splice(at, 1);
  if (!lane.started.includes(item)) lane.started.push(item);
  item.delivery = { ...item.delivery, status, error };
  // The one that is being sent stays, however many are withdrawn meanwhile.
  while (lane.started.length > MAX_FINISHED) {
    lane.started.splice(lane.started.findIndex(({ delivery }) => delivery.status !== "sending"), 1);
  }
}
```

The loop checks the item after every `await`:

```ts
const { sendMode, sendReason } = await adapter.sendMode(sessionId);
if (waiting[0] !== item) continue; // withdrawn meanwhile
if (sendMode === "unsupported") { /* as before */ }
if (sendMode === "when-idle") {
  const held = await adapter.isHeld(sessionId);
  if (waiting[0] !== item) continue;
  if (held !== false) { /* as before */ }
}
if (signal.aborted) return;
this.#move(lane, item, "sending");
try {
  await adapter.send(sessionId, item.text, AbortSignal.any([signal, item.abort.signal]));
  this.#move(lane, item, item.abort.signal.aborted ? "stopped" : "delivered");
} catch (error) {
  if (item.abort.signal.aborted) { this.#move(lane, item, "stopped"); continue; }
  if (error instanceof NotReadyError && waitsOut()) {
    started.splice(started.indexOf(item), 1);
    waiting.unshift(item);
    // status back to "queued", return, as before
  }
  // the rest as before
}
```

Traps in the current code:
- `delivery.ts:142` uses `started.pop()`. That is wrong once a withdrawn item can be pushed behind the sending one.
- `delivery.ts:112` shifts the oldest started item, which can be the sending one.
- `list()` must sort by `order`, because `sessions.ts:87` promises "oldest first".

`interrupt`: a waiting item gets `abort.abort()` and `#move(..., "stopped")`. A sending item is refused if it is already aborted or the adapter has `noInterrupt`. Otherwise it is aborted, and the answer still says `sending`.

`interruptOf`, in this order:
1. A sending item: the stopping text, else `noInterrupt`, else its ID.
2. Nothing sends and `held === true`: the text for another program.
3. `held === null` and the adapter has `noInterrupt`: that text.
4. Else "No turn from Kaiba is running".

Compute it in `SessionService.state` after the awaits, next to `deliveries`, so both describe the same moment.

**`runCli`.** Verified with a probe on Bun 1.3.9: `detached: true` makes the child the leader of its own group, and a grandchild with closed output that ignores SIGTERM survives `close`.

```ts
const signalGroup = (name: NodeJS.Signals) => {
  // Without a PID nothing has started, and a wrong number could reach the group of Kaiba.
  if (!child.pid) return;
  try { process.kill(-child.pid, name); } catch { /* The group has already ended. */ }
};
```

`abort` sends SIGTERM and sets the SIGKILL timer. In `close`, if `signal.aborted`, call `signalGroup("SIGKILL")` before `finish`, for tools that no longer hold stderr. After a normal end, signal nothing.

**`service.list`.** `const [support, held] = await Promise.all([adapter.sendMode(nativeId), adapter.isHeld(nativeId)])`.

**Route.** Next to `/messages`, with one shared helper that parses a string field of the body. The 404 comes from the middleware at `app.ts:178`. Add a separate exact entry to `ALLOWED_WRITES`.

**Fixture server.** The list maps to `{ ...session, held }` (type the JSON as `Omit<AgentSession, "held">`). Both `session.state` frames get `interrupt: { deliveryId: null, reason: "No turn from Kaiba is running" }`. No interrupt route is needed, because the e2e tests replace `fetch` for it.

```bash
bun run typecheck && bun test tests/server && bun test
```
**Commit:** `feat(sessions): stop a turn, withdraw a message, and list who holds a session`

---

## Task 2: Client access and session model

**Files:** new `src/client/lib/sessions.ts`, `src/client/inspector/session-model.ts`, `tests/client/lib/sessions.test.ts`, `tests/client/inspector/session-model.test.ts`.

**Consumes:** `ApiError` (`lib/api.ts`), `createSseParser` and `sleep` (`lib/stream.ts`), the types of task 1.

**Produces:** the interfaces of the spec, plus:

```ts
export const sessionApi: SessionApi; // lib/sessions.ts
export function otherInUse(sessions: readonly AgentSession[], chosen: AgentSession): AgentSession | undefined;
```

### Tests first

`sessions.test.ts` (copy the `serve` and `body` helpers of `stream.test.ts`):
1. `list("example-app-42", "issue:43")` asks for `/api/epics/example-app-42/nodes/issue%3A43/sessions`.
2. `send` and `interrupt` POST JSON with `Content-Type: application/json`. A 409 with `{error}` rejects with an `ApiError` that has both.
3. Status 200 without an event reports no `live`. The first `session.entries` reports `live` once.
4. A 404 calls `onMissing` once per attempt and tries again.
5. A stream that ends before its first entries calls `onMissing`. One that ends after them does not. A rejected `fetch` and a 502 do not.
6. Silence: `silenceMs: 20` leads to `lost` and a second request, without `onMissing`.
7. Close inside `onEntries` drops the rest of the chunk. After close there is no callback and no request.
8. Bad JSON and unknown events are skipped.

`session-model.test.ts`:
9. `defaultSession`, one row each:
   - A held worktree session wins over a free thread one.
   - A held thread session wins over a newer held worktree reviewer.
   - T3 Code (`live`, thread) wins over a held native thread session.
   - Of two equal ones, the newest wins.
   - A free branch session wins over a held mention.
   - Only mentions: the held one wins. An empty list gives `undefined`.
10. `mergeEntries`: a known ID is replaced in place, new ones are appended, `reset` drops earlier ones, a cap of 3 keeps the last three, the inputs are unchanged, and `MAX_LOG_ENTRIES >= MAX_TAIL_ENTRIES`.
11. `withoutImages`:

| Input | Output |
| --- | --- |
| `![a](https://x.test/a.png)` | `[Image: a](https://x.test/a.png)` |
| `![](https://x.test/a.png)` | `[Image](https://x.test/a.png)` |
| `![a [b] c](https://x.test/a)` | `[Image: a [b] c](https://x.test/a)` |
| `!![a](https://x.test/a)` | `!\u2060[Image: a](https://x.test/a)` |
| `![a](https://x.test/a "t")` | `!\u2060[a](https://x.test/a "t")` |
| `vec![1, 2]` | unchanged |
| an image inside a closed or an unclosed fence (three backticks or `~~~~`) | unchanged |
| an image after a fence, and with CRLF line ends | rewritten |

12. Property test: for every combination of up to six parts of `["!", "[", "]", "(", ")", "a", "\\", "https://x.test"]`, the output outside of fences has no `![` before a later `](`.
13. `canHaveAgent`: true for issue, scout and architect. False for a release without a thread, true with one. False for `undefined`.

### Implementation

- The stream loop follows `lib/stream.ts:44-110`, with these differences: no event ID, `live` only on the first entries, `onMissing` as tested. Check `signal.aborted` before calling `onMissing`, so a closed stream reports nothing.
- `fetcher` defaults to a call-time lookup: `(url, init) => fetch(url, init)`. The API adds `AbortSignal.timeout(30_000)`. The stream must not have that timeout.
- `mergeEntries` uses a `Map`: setting a known key keeps its place. Then `.slice(-cap)`.
- `withoutImages` normalizes line ends and walks the lines with the kit's own rule, copied exactly: `/^\s*(?:(`{3,})([^`]*)|(~{3,})(.*))$/`. A closing line, when trimmed, has only marker characters and at least as many as the opening one. In each part outside of fences:

```ts
const IMAGE = /!\[((?:[^[\]\\]|\\.|\[[^[\]]*\])*)\]\(([^()\s]*(?:\([^()\s]*\)[^()\s]*)*)\)/g;
const linked = part.replace(IMAGE, (_all, alt: string, url: string) =>
  `[Image${alt.trim() ? `: ${alt}` : ""}](${url})`);
const last = linked.lastIndexOf("](");
return linked.replace(/!\[/g, (found, at: number) => (at < last ? "!\u2060[" : found));
```

  The second step has to come after the first, because `!![a](b)` becomes a new image otherwise. A relative address such as `/api/x` would also be a request (`safeMediaUrl` in the kit allows it), and this covers it.

```bash
bun run typecheck && bun test tests/client
```
**Commit:** `feat(sessions): session API, stream and model for the page`

---

## Task 3: Composer state and context

**Files:** new `src/client/inspector/{composer-state,context}.ts`, `tests/client/inspector/{composer-state,context}.test.ts`.

**Consumes:** `ApiError`, `Timeline`, `edgeEnds` (`canvas/layout.ts:66`), the shared types. Do not import `looks.tsx` here, because these tests run without a DOM.

**Produces,** besides the spec's functions:

```ts
// composer-state.ts
export const EMPTY: ComposerState;
export function edit(s: ComposerState, draft: string): ComposerState;   // clears the error
export function begin(s: ComposerState): ComposerState;                 // posting = draft
export function putBack(s: ComposerState, id: string): ComposerState;   // uses insertSteering
export function discard(s: ComposerState, id: string): ComposerState;
export function canSend(s: ComposerState): boolean;
export function sendFailure(error: unknown): string;
export interface DeliveryRow {
  id: string; status: DeliveryStatus; error: string | null; text: string | undefined; offered: boolean;
}
export function deliveryRows(s: ComposerState, all: readonly SessionDelivery[]): DeliveryRow[];
export function sendHint(facts: {
  sendMode: SendMode; sendReason: string | null; held: boolean | null;
  isSending: boolean; needsConsent: boolean;
}): string;
export function composerOf(sessionId: string): {
  state(): ComposerState;
  update(change: (s: ComposerState) => ComposerState): void;
};

// context.ts
export interface NodeRef { id: string; label: string; status: NodeStatus }
export type Wait =
  | { kind: "node"; node: NodeRef } | { kind: "hazard"; text: string }
  | { kind: "ci"; url: string | undefined } | { kind: "council" }
  | { kind: "pr"; number: number; url: string };
export interface NodeContext {
  status: NodeStatus; role: string | undefined; model: string | undefined;
  epic: { title: string; url: string }; wave: number | undefined;
  follows: NodeRef[]; dependsOn: NodeRef[];
  now: { text: string; ts: string | undefined } | undefined;
  why: { text: string; url: string | undefined };
  waitsOn: Wait[];
}
/** The latest tool line if the agent works on this node, else what the epic says. */
export function nowOf(context: NodeContext, entries: readonly SessionEntry[], isWorking: boolean): NodeContext["now"];
```

### Tests first

`composer-state.test.ts`:
1. `begin` then `accept`: the draft is `""`, `posting` is null, `sent[id]` is the text. `begin` then `refuse("x")`: the draft is kept and the error is `x`.
2. `settle` with a failed known ID and an empty draft puts the text back and removes it from `sent`. The next `settle` with the same list returns the **same object**.
3. With a draft, the ID is `offered` once and the draft is unchanged.
4. Failure before the 202: `settle` while posting changes nothing. After `accept`, `settle` with the same list puts the text back.
5. Two failures at once: the first fills the draft, the second is offered.
6. `stopped` and `delivered` never touch the draft. An unknown ID is ignored.
7. `insertSteering("", "A")` is `"A"`, `("B", "A")` is `"B\n\nA"`, and `("B\n\nA", "A")` is unchanged.
8. `canSend` is false for blank text, for 8,001 characters and while posting.
9. `sendFailure`: a 404 gives "Kaiba has restarted. Send it again.". 403, 409 and 429 give the server's text. A `TypeError` and a timeout give the text for a network failure.
10. `deliveryRows`: `[delivered, failed, queued]` gives only the queued row, `[delivered, delivered]` gives the last. An offered ID that the server has dropped still has a row with its text.
11. `sendHint` in this order: mention, unsupported (`sendReason`), sending, live, held, free. A session that Kaiba sends to is also `held`, and has to give the sending text.
12. `composerOf("a")` and `composerOf("b")` do not share a draft.

`context.test.ts` (golden events and small made-up ones):
13. `issue:44` at the end: `dependsOn` is `issue:43`, `follows` is empty, `waitsOn` is `[]` because it is merged. `issue:43` follows `architect:lead`.
14. A running node with a failed, a merged and a skipped dependency waits only on the failed one. A `feeds` edge never makes it wait.
15. An open hazard of the node counts. A resolved one and one of another node do not.
16. Pending CI, a council without a verdict and an open PR each give one entry.
17. Without a link, `why` is the epic's `charter.goal`. If that is no string, it is the epic's title.
18. `nowOf`: working with a tool entry gives its text and time. Not working gives `activity`. Without activity it is the last event of the node.
19. A node that is not in `latest` gives `undefined`.

### Implementation

- `settle` returns `s` itself when nothing changes. It runs from an effect, and a new object each time would make that effect loop.
- Keep the drafts in one `createSignal<Readonly<Record<string, ComposerState>>>({})`, not a store. `setStore` merges objects, so it is easy to keep a deleted key of `sent`. In `bun test`, solid-js resolves to its server build: reading and writing work, effects and memos do not react.
- `sent` is not pruned. After a restart the server's list is empty, and pruning would lose the text of a message that never arrived.
- "Finished" means `TERMINAL_NODE_STATUSES`.

```bash
bun run typecheck && bun test tests/client
```
**Commit:** `feat(sessions): composer state and node context`

---

## Task 4: UI

**Files**
- New in `src/client/inspector/`: `SessionPanel.tsx`, `SessionPicker.tsx`, `SessionLog.tsx`, `SessionComposer.tsx`, `ContextCard.tsx`, `facts.tsx`, `session.css`
- Changed: `Inspector.tsx`, `CanvasView.tsx`, `SequenceView.tsx`

**Consumes:** everything from tasks 2 and 3. **Produces:** `InspectorProps` with `epicId` and `latestHazards`, and these hooks for the e2e tests: `data-tab` on the `aside`, `data-panel="session"`, region "Session log", combobox "Session", test IDs `session-state`, `session-hint`, `delivery`, `context-card`.

There is no component test runner in this repo, so the behavior is tested in task 5. Before the commit, run the app against the fixture server and check the points under "Check".

### Step 1: `Inspector.tsx`

- Move `Fact` and `Chip` to `facts.tsx` without a change. The card needs `Fact`, because it keeps a link's DOM (and its focus) when the timeline is loaded again.
- `type Tab = "session" | "overview" | "events"`. In the selection effect (`:143`) the tab for no `seq` is `canHaveAgent(props.timeline.latest?.nodes[node]) ? "session" : "overview"`. `on` does not track it, so a later event changes nothing.
- Three triggers in `grid-cols-3`: Session, Overview, Events. In the DOM the session **content** comes last. The test at `canvas.e2e.ts:892` tabs from the tab list straight to the events.
- Mounting and activity:

```ts
const isSessionActive = () =>
  nodeId() !== undefined && props.selection?.node === nodeId() && tab() === "session";
const isGone = () => !props.timeline.latest?.nodes[nodeId() ?? ""];
/** The node whose Session has shown. It stays mounted while another tab shows. */
const sessionNode = createMemo<string | undefined>((before) => {
  const id = nodeId();
  if (id === undefined || isGone()) return undefined;
  return isSessionActive() || before === id ? id : undefined;
});
```

  Comparing with `props.selection?.node` matters: `shown` follows one effect later, and without it a reopened inspector would open the old node's stream for a moment.
- `<Show when={sessionNode()} keyed>` mounts `SessionPanel`. The fallback is "This node no longer exists in the epic."
- Session content: `forceMount hidden={false} tabIndex={sessionNode() ? -1 : 0}`, class `absolute inset-0 mt-0 flex flex-col overflow-hidden`, and `invisible` when not chosen. Do not use `TAB_PANEL`, which scrolls.
- Views: `CanvasView` passes `epicId={props.epicId} latestHazards={props.hazards}`, not `hazards()`. `SequenceView` passes the same two props.

### Step 2: `SessionPanel.tsx`

- List: `createLiveQuery(() => sessionApi.list(epicId, nodeId), concerns)`, where `concerns` accepts `epic.changed` of this epic and `epic.event` with this `node`. It loads at once when created.
- `isShown = active && page is visible` (`visibilitychange`). An interval of 30 seconds calls `refetch` while `isShown()`.
- `choose(id)` sets the ID, clears the entries and sets the state to undefined in one `batch`. An effect calls it with `defaultSession` only while nothing is chosen.
- One stream:

```ts
const streamId = createMemo(() => (isShown() ? chosenId() : undefined));
createEffect(on(streamId, (id) => {
  if (id === undefined) return;
  setStatus("connecting"); // the stream only reports changes
  onCleanup(openSessionStream(id, {
    onEntries: (update) => setEntries((before) => mergeEntries(before, update)),
    onState: setState, onStatus: setStatus, onMissing: query.refetch,
  }));
}));
```

- Keep the raw `entries` in a signal and pass them to `createReconciledList(entries, "id")` only for display. `reconcile` changes the store's own objects, so never merge from the store.
- The chosen session stays known after it leaves the list: a memo returns the listed one, else its previous value if the ID is the same.
- Fresh facts come from `state() ?? session`. `isSending` is any delivery with `sending`, and it wins over `held` in every label.
- Consent for mentions is a `Set` of IDs in this component. The panel is keyed by node, so it is gone with the node.
- Log and composer sit inside `<Show when={chosenId()} keyed>`, so scroll position and focus never carry over to another session.
- "Use this agent", "Show it", "Try again", "Withdraw", "Put it back" and "Discard" can all disappear on use. Before that, focus the inspector: `element.closest<HTMLElement>(".inspector")?.focus({ preventScroll: true })`. Otherwise the body has the focus and the next letters move the canvas.

### Step 3: `SessionPicker.tsx`

- Kit `Select` with `aria-label="Session"`, `options: { value, label, description }[]`, `value`, `onChange(value: string)`. The trigger only shows `label`.
- Set `allowDuplicateSelectionEvents`. Without it, picking the mention that is already chosen fires nothing, and that choice counts as consent.
- A value that is not in `options` is shown as "`<id>` (unavailable)". So add the chosen session to the options when the list no longer has it.
- Memoize `options` with an `equals` on value, label and description. A new array rebuilds an open list box every 30 seconds.
- One session: plain text. Provider names: `AGENT_LABELS` (`dashboard/world.ts:24`) plus "T3 Code".

### Step 4: `SessionLog.tsx`

- Scroller: `role="region" aria-label="Session log" tabindex="0"`, without `aria-live`. An inner element holds the first line and the entries.
- Following:

```ts
let follows = true;
const toEnd = () => { scroller.scrollTop = scroller.scrollHeight; };
const onScroll = () => {
  follows = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 32;
  setAtEnd(follows);
};
onMount(() => {
  const observer = new ResizeObserver(() => { if (follows) toEnd(); else onScroll(); });
  observer.observe(scroller); // it also shrinks when the composer grows
  observer.observe(inner);
  onCleanup(() => observer.disconnect());
});
```

- "Jump to latest" sets `follows = true`, calls `toEnd()` without smooth scrolling (its steps would end the following) and focuses the scroller, because the button disappears.
- User and assistant: kit `Markdown` with `text={withoutImages(entry.text)}`. Tool: one line, `truncate font-mono` with a `title`. Render rows with `<For>` over the reconciled list.

### Step 5: `SessionComposer.tsx`

- Kit `Textarea`: all other props reach the element. Pass `ref`, `value`, `readOnly` (never `disabled`), `rows={2}`, `aria-label`, `aria-describedby`. Override its `min-h-[80px]` and `text-sm` with `min-h-0 max-md:text-base`.
- Put `onKeyDown` on the textarea only. Solid passes events of a portal to its component parents, so a handler on the form would also get the keys of the dialog.

```ts
const onKeyDown = (event: KeyboardEvent) => {
  if (event.isComposing) {
    // The Escape that ends a composition must not close the inspector.
    if (event.key === "Escape") event.stopPropagation();
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault(); // createInspectorFocus ignores it then
    return focusInspector();
  }
  if (event.key !== "Enter" || event.shiftKey) return;
  if (isCoarse() && !event.ctrlKey && !event.metaKey) return;
  event.preventDefault();
  void send();
};
```

- `send` returns at once unless `canSend`, consent and `sendMode !== "unsupported"`. It takes the session ID and `composerOf(id)` before the `await`, so an answer after a change of session reaches the right draft. After `accept` it calls `settle` with the latest deliveries. A 404 also calls `refetch`.
- `createEffect(on(() => props.deliveries, (all) => composer.update((s) => settle(s, all))))`.
- Buttons use `aria-disabled` plus a guard in `onClick`, with `aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`. The kit has no style for it.
- Steering: `update(s => edit(s, insertSteering(s.draft, text)))`, focus the field, caret to the end. It does nothing while posting.
- Rows: `createReconciledList(rows, "id")`, so a button keeps the focus when a new state arrives. They sit in a `role="status"` element.
- "Stop turn" always stays in the DOM. The dialog returns the focus to the element that opened it only if that is still connected.
- Dialog: `Dialog open onOpenChange`, `DialogContent hideCloseButton initialFocus={() => keepButton}`, `DialogTitle`, `DialogDescription`, `DialogFooter`. Store `interrupt.deliveryId` in a signal when it opens and send that one. The kit prevents the default on Escape, so the inspector stays open.
- Always send the stop request and show the server's 409. Do not guess from a state that can be a second old.

### Step 6: `ContextCard.tsx`

- Input: `nodeContext(timeline, nodeId, latestHazards)` in a memo. Use `Fact` for single values and `Index` for lists, because every timeline update creates new objects.
- Every address goes through `ExternalLink`. Role and model only for match type `thread`.
- The toggle in the picker row has `aria-expanded` and `aria-controls`. It starts open unless `(width < 48rem)` matches.

### Step 7: `session.css`

```css
.session-card { flex: 0 1 auto; min-height: 4rem; max-height: 10rem; overflow-y: auto; }
.session-log { flex: 1 0 12.5rem; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
.session-field { field-sizing: content; max-height: 7rem; }
@media (width < 48rem) or (height < 45rem) { .session-log { flex: 1 1 4rem; } }
@media (width < 48rem) {
  .canvas > .inspector,
  .inspector[data-tab="session"] { height: max(16.5rem, min(70%, 100% - 11.5rem)); }
}
@media (width < 48rem) and (height < 45rem) {
  .canvas > .inspector,
  .inspector[data-tab="session"] { height: calc(100% - 4.5rem); }
}
```

At 1280x800 the panel has about 560px: picker 52, card 160, log 200, and about 150 for the rest. A long title takes more, so the card has to be the part that shrinks. On phones the five buttons fit in one row only with `px-2 text-xs`.

**Check** (`bun run build:e2e`, then `bun e2e/fixture-server.ts <free port>`): issue 43 opens Session, a message arrives in the log, Escape twice closes, the log keeps 200px with the card open, and a phone shows field and buttons. Stop the server by port.

```bash
bun run typecheck && bun test && bun run build
```
**Commit:** `feat(inspector): agent session with live log, context and composer`

---

## Task 5: e2e

**Files:** new `e2e/session.e2e.ts`, changed `e2e/{canvas,sequence}.e2e.ts`.

### `session.e2e.ts`: the stub

An `addInitScript` replaces `window.fetch` as `serveLive` does (`canvas.e2e.ts:1478`). It handles only the paths of sessions and passes everything else on.
- The page asks for `issue%3A43`, so decode the node before the lookup.
- A stream registers itself in `window.fake.open` and leaves it when `init.signal` aborts, where it also calls `controller.error(signal.reason)`. "Only one stream" reads the length of that list.
- `send` and `interrupt` are recorded with path and body, and answer with what the test has set, also a pending promise.
- An answer made in the page logs no network error, so the 404 and 409 cases need no `allowedProblems`.

### Tests (all four projects unless noted)

1. Default tab: `issue:43` opens Session, `phase:charter` opens Overview. A second click on the card keeps the tab the user chose.
2. Real HTTP (no stub): send `Hello from <project name>`. It appears in the log and the field is empty. Assert only that text, because the fixture shares its streams between parallel tests.
3. Picker: the agent of the node is chosen, not a newer reviewer in the worktree. A choice changes log and field, and the first draft is back after a return.
4. Live entries: a new one appears, a known ID is replaced, and an unchanged row is still the same element.
5. Follow: at the end it stays there. After scrolling up it does not move and "Jump to latest" shows. A click goes to the end and focuses the log.
6. Send modes: the hint for live, free, held (with "Open thread"), sending and unsupported. Unsupported sends nothing on Enter.
7. Keys: Shift+Enter breaks the line. Enter sends on desktop and breaks the line on mobile. Ctrl+Enter sends on both.
8. Failure: a rejected request and a 409 keep the draft and show their text. A pending request makes the field read-only, and a second Enter sends nothing.
9. A failed delivery puts its text back once. With a draft it is offered, and "Put it back" and "Discard" work.
10. Mention: sending needs "Use this agent". After another node and back, it is needed again.
11. Steering: Nudge fills and focuses the field and sends nothing. A second click adds nothing.
12. Stop: the dialog starts on "Keep running". Confirming posts the ID from when it opened, also when the state has moved on. The focus returns to "Stop turn".
13. Withdraw posts the ID of the queued row, and the focus is on the inspector.
14. Escape: field, then inspector, then closed with the card focused. In the dialog it only closes the dialog.
15. Typing `jlgf+0` in the field leaves the camera alone. The same after a click on a blocked Send.
16. Images: entries with a remote, a relative, a nested and a `!![` image. The log has no `img`, and `page.on("request")` sees none of the addresses.
17. One stream: 1 while open. 0 after another tab, after closing and with a hidden page. 1 after a change of node.
18. A stream that ends before its first entries loads the list again. A session that left the list stays chosen, with the notice.
19. Sizes: at 1280x800 with the card open the log is at least 200px high. At 390x844 it is at least 120px, and field and every button are in the viewport and at least 44px high.
20. Replay: after a scrub to 22 the hint shows, and the card still has the live state.

### Existing assertions

| Place | Change |
| --- | --- |
| `canvas.e2e.ts:734` | Click Overview before the measurements |
| `:882-890` | The next card has Session selected, `[0, 0, 0]` |
| `:987` | Click Overview, run `expectNarrow`, then Session and `expectNarrow` again |
| `:1004` | Click Overview before the role queries |
| `:1356` | Click Overview first, also for the zero counts |
| `:1558` | Click Overview, count in `[data-panel="overview"] dd a` (still 4) |
| `sequence.e2e.ts:205` | `toHaveCount(3)` |

Run both files completely. The sheet of a phone is taller now, and more tests than these look at where a card is.

```bash
mkdir -p ~/.cache/agent-tmp/inspector-sessions && export TMPDIR=~/.cache/agent-tmp/inspector-sessions
bun run verify:e2e e2e/session.e2e.ts
bun run verify:e2e e2e/canvas.e2e.ts e2e/sequence.e2e.ts
bun run typecheck && bun test && bun run verify:e2e
```
**Commit:** `test(inspector): agent sessions end to end`

---

## Decisions on the open points

These win over the text above and over the spec.

1. The delivery rows get `max-height: 6rem` and scroll, as a third exception.
2. The order of the default session stays. The match type stands next to the picker, so a reviewer is never shown without its label.
3. The card shrinks and the log keeps 200px.
4. After `close` of a stopped turn, the group gets a SIGKILL, because a tool that closed its output can survive.
5. Only Claude Code, Codex and Antigravity run in a group of their own: `CliCall` gets `ownGroup?: boolean`, and these three adapters set it. OpenCode and T3 Code keep the signal to the direct child, so a stop of Kaiba never reaches a shared service.
6. "Withdraw" may stop a turn that started just before the click. The user wanted that message gone.
7. For T3 Code, the reason "T3 Code runs this turn. Stop it there." shows also while Kaiba sends nothing.
8. The size of the copy button in code blocks belongs to the kit.
