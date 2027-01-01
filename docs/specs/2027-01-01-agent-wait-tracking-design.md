# Agent wait tracking

`auto-approve: true` ("auto-approve: true", from the assignment of epic #132)

Issue #156 (S9), risk tier T3: Kaiba can message live agents by itself when this is switched on.

## Goal

Kaiba says which agent waits, for how long and for what. A wait gets more prominent only when nothing
happens any more at the thing that it is for. A stuck agent can get one prepared message.

## Chosen approaches

- **The server derives waits.** Only it sees sessions, leases and claims, the dashboard needs them for
  every epic, and an automatic message must not depend on an open page. A wait is derived from the
  stored events each time it is read, plus the last readings of the host. Only messages are stored.
- **Quiet time, not age, raises the level.** `now - last_activity_at` against two thresholds.
- **One message per wait, as a database constraint.** The row is written before the message is sent, so
  neither a restart nor a second server can send it twice. A failed message is not repeated either.
- **Automatic messages are off by default.** They only go to waits that became stuck while this server
  ran, so switching it on does not message every old epic at once.

## Contract

`kaiba/src/shared/waits.ts` holds the types. In short:

- `NodeWait`: `id`, `node`, `since`, `on`, `detail`, `target`, `last_activity_at`, `level`, `agents`,
  `offer`.
- `WaitMessage`: what was sent for which wait, when, to which session, by whom, and what became of it.
- `EpicDetail` gets `waits`, `wait_messages` (the latest per node) and `waits_ready`. `EpicListItem` gets
  `waits: WaitCounts`. `StreamEvents` gets `waits.changed: { epic_id }`.
- `POST /api/epics/:id/nodes/:node/nudge` with `{ waitId, sessionId }` answers 202 with
  `{ message: WaitMessage }`. It is one more entry of `ALLOWED_WRITES`, so origin, JSON and operator
  rules of `writeGuard` apply. 404: no such epic or node. 409 with a reason: the wait is over or another
  one, it is not stuck, a message was already sent, or this session cannot take it.

## Which nodes wait

Only in an epic that is neither `closed` nor `failed`. Never a `phase`, never a node with a terminal
status. The node is a candidate when its status is `waiting` or `isActive` (jobs.ts, moved to shared).

What it waits for, the first that fits. The third column says where a wait starts that only this source
has said, see below:

| `on` | When | Start, for `since` and `id` |
| --- | --- | --- |
| `user` | The last entry of its session is a question tool (`AskUserQuestion`, `ExitPlanMode`, `request_user_input`, `question`) | That entry, `question:<entry id>` |
| named in an event | The latest event of the child with `data.waits_on = {kind, node?, class?}`, until its next event | The first event that said so, `event:<seq>` |
| `child` | `council` without a verdict. `detail` "Council round 2" | `council.started` |
| `ci` | `ci.state` is `pending` | The event that set it |
| `gpu` | A pending change claim of `child:<key>` in this epic. `detail` is the workload | `acquired_at`, `gpu:<pool>:<target>:<acquired_at>` |
| `coordinator` | `child.finished` and no later event of the child or `child.launched` | `child.finished` |
| from text | The last event of the child or `activity` says that it waits for CI or checks, a lease or emulator, a GPU, or `#<issue>` of this epic | The first event that said so |
| `unknown` | Status `waiting` | The event that set `waiting` |
| `unknown` | Status not `waiting`, and quiet for at least the warning threshold | The last activity, `event:<seq of the last event of the node>` |

`data.waits_on` is an optional addition to the free `data` object of an event. Everything in it is checked
against the known kinds, node IDs and lease classes, and ignored otherwise. Setting the same status again
does not start a new wait.

**The ID belongs to what the node waits for, and not to the source that says it.** After each event,
`EpicLog` looks at all sources in the events at once: `waits_on`, `council`, `ci`, `child.finished`, the
texts and the status. Each says a kind and, if it can, which one: the node, the council round, the lease
class, or the commit of the checks.

- **Same wait:** the same kind and the same one. A source that does not say which one means the one that is
  there, and the next source that says it only adds that. So "waiting for CI", `waits_on: {kind: "ci"}` and
  `ci.state: pending` are one wait in any order. So are a council and a `child` without a valid node.
- **ID and `since`:** the first event that said it, for as long as any source still says it, also below one
  that counts more.
- **End:** no source says it any more. An event of the child replaces what it said before and an older
  `activity`. `child.launched` ends both. Checks of another commit and another council round are other waits,
  also when the agent waits for them without a break.

So an agent that answers a message with "still waiting for CI" gets no second one.

**A pending claim on a graphics card is no event**, and its file is gone when it ends. It is one wait with
what the events say at any time while it is pending, and with the other pending claims of the node. The ID is
that of whatever came first. Two things keep it after the claim is gone, also over a restart:

- The table `wait_names` stores which names are one wait, as soon as Kaiba has seen both together.
- After a message about a graphics card, the first thing that the child says or asks for is its answer. If
  that is a graphics card again, it is the same wait, also with a new claim.

An event is about a node when `node` or `patch.nodes` names it, or its actor is `child:<key>`.

## Last activity

The latest of `since` and:

- **every kind but `user` and `coordinator`:** the last event about the node, except `child.stalled` and
  `hazard.*`, and the last change of any session that fits by thread, worktree or branch, or that mentions
  the node. Before its PR, a working agent usually fits only by its mention. Such a session counts only if it
  changed within the last stuck threshold, as an older one cannot change the level. The time is checked
  before its prompt is searched.
- **`child` with a target node:** also the last activity of that node, one level deep.
- **`ci`:** the check counts as running for 2 hours from its start, as no event reports its progress. Without an
  event for it, that is the last time that the agent said so.
- **`lease`:** now, while another holder has a lease of that class that has not expired.
- **`gpu`:** now, while another holder has a use claim of the same pool that has not expired.
- **`user`, `coordinator`:** only events about the node. Nobody works then, so the clock alone decides.

It never goes back for the same wait, so a lease that is released does not make a wait stuck at once.

`level`: `stuck` from `KAIBA_WAIT_STUCK_MINUTES` (60) on, `warning` from `KAIBA_WAIT_WARN_MINUTES` (20) on,
else `waiting`. The server refuses to start unless warn < stuck. A wait for the `coordinator` stays at
`warning`, as no agent is stuck then, and merges wait in line.

`agents` is the number of those sessions that changed in the last 3 minutes.

## Messages

- **Text:** fixed words of Kaiba with the node ID, the kind in words, a checked `detail` and the time since
  when it waits. Never an event summary, label or activity: those are written by others, and the agent
  would read them as instructions. It asks the agent to go on if what it waits for is over, or else to
  say what blocks it, and to do nothing else because of this message. It says that Kaiba wrote it.
- **Never for `user`:** it could pass for the answer. Never for `coordinator`: the agent is done.
- **Targets:** sessions that fit by thread, worktree or branch and can take a message. One that only mentions
  the node is never a target, is not searched for a question, and does not count below. The user picks
  one. An automatic message needs exactly one candidate of the strongest kind of match.
- **Automatic:** `KAIBA_WAIT_AUTO_MESSAGE=1`, epic status `active`, became stuck after this server
  started, and no message to this node within the last stuck threshold.
- **Delivery:** `DeliveryQueue` asks right before it sends whether the message is still wanted. If the
  wait is over or no longer stuck by then, it is withdrawn (`stopped`).
- **Restart:** the queue lives in memory, so open messages become `failed` with "Kaiba restarted" at the
  next start, and are not sent again.
- The table `wait_messages` has no foreign key, as a new ingest deletes and recreates the epic.

## Reading the host

`WaitTracker` refreshes the readings every 30 s, one node after the other, never twice at once, and only for
candidates. It looks at the last entry of a session only when that session has changed. A failed reading
keeps the last one: a locked database, a folder without access, or a Git that does not answer is not the same
as no session. Until all of it could be read again, no automatic message goes out. It publishes
`waits.changed` only when something other than `last_activity_at` has changed.

**The first reading after a start.** A node counts as read after one complete reading: every provider, the
last entry, and the leases and claims of the host. Before that its level stays `waiting`, and so does that of
a node that waits for it, as an agent that reports rarely would look stuck. `waits_ready` is false until every
candidate of the epic counts as read. A candidate that comes later does not make it false again.

Some readings can never be complete, for example with a database of another version of a provider. So after
10 tries, which are 5 minutes by default, a node counts as read with what there is. It can then look stuck
although it works, but the other way round a stuck agent would stay hidden for good. Kaiba still sends it
nothing by itself.

## In the app

- **Card:** a badge at the top right corner with the elapsed time, next to the hazards, visible at every
  zoom. Neutral while `waiting`, warning or destructive above. While agents work for a waiting node the
  card breathes like a running one and says how many. The button label says all of it.
- **Live jobs:** also lists waiting nodes, except for `coordinator` without agents. The row says what it
  waits for and for how long.
- **Inspector:** a strip under the header on every tab: for what, since when, how long it has been quiet,
  how many agents work. When stuck: the text, the target, "Send message". After that: when it was sent,
  by whom, what it said, and whether it arrived. The last message stays visible after the wait.
- **Alerts:** one per wait with a raised level, `epic:<epic>:wait:<node>`, `warn` or `error`. The
  signature holds the level and the wait, so a dismissed warning returns only as stuck. While
  `waits_ready` is false, wait alerts count as unknown: dismissals stay, and nothing is announced again.
- **Dashboard:** `epicAttention` uses `waits`: stuck nodes are an error, and long waits a warning. The
  60-minute rule goes.
- **Replay:** the past shows no waits, as the server only knows those of now.

## Temp space (from #167)

One constant for the alert and the World page: warning from 70 %, critical from 80 %, which is the share that one
user can fill. Each level ends 5 points below its start. The alert says "Temp space is almost full"
(critical) or "Temp space is filling up" (warning).

## Not included

Waits in a replay, settings in the page, and the documentation of `data.waits_on` in `contracts/`, which
this issue does not own.
