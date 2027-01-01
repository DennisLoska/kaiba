# Deadlock detection between leases and GPU claims

`auto-approve: true` ("auto-approve: true", from the assignment of epic #132)

Issue #160 (S11), risk tier T3: every agent on the host uses `epic-gate`, also while this is installed.

## Goal

Nobody waits for something that can never come. `epic-gate` knows who waits for whom, refuses the request
that would close a circle, and says what to release. Kaiba shows at a glance who holds what, who waits
for whom and for how long, and where a circle is.

## Chosen approaches

- **Waits are files next to leases and claims**, one per agent and resource, written by `epic-gate` only.
  The installed version never looks into that directory, so both versions can run side by side.
- **Blockers are computed, never trusted from a file.** A stored name can be out of date as soon as
  another agent releases. The same code that refuses a request says who blocks it, also for the stored
  requests of others. The file has the last result only for readers.
- **One of several holders can be enough.** Three agents hold the three emulators. If one of them is
  merely busy, the waiter will get a slot. So it is a deadlock only when *none* of them can go on.
- **The request that closes the circle is refused, not the others.** They keep their place.
- **A new exit code, 4.** Exit 3 means "ask again later", which is the one wrong answer here.

## Identity

An agent is `owner` and `epic_id` together, as before. In an epic that is `child:<key>` or `coordinator`
with `--epic`, else the thread ID without an epic, and the same pair for every lease and claim. The gate
cannot match other pairs, so `lease acquire`, `gpu use` and `gpu change` put a text in `data.warnings` for:

- an actor (`child:43`, `coordinator`) without `--epic`: not unique on the host;
- any other owner with `--epic`: the gate cannot see that it is the same agent as `child:<key>`.

They are not refused, because agents that run now use both forms. `emu-pool` holders are never matched, and
count as agents that are busy.

## Wait file

`agent-world/waits/<32 hex digits>.json`, written atomically:

```jsonc
{"v":1,"owner":"child:43","epic_id":"example-app-42",
 "resource":{"kind":"lease","class":"emulators","scope":null,"device":null,"need_bytes":null},
 // or {"kind":"gpu","type":"change","pool":"0000:01:00.0","target":"example-render","need_bytes":null}
 "state":"waiting",                // or "deadlock"
 "reason":"full",                  // see below
 "until":"any",                    // or "all", "other"
 "blocked_by":[{"owner":"child:44","epic_id":"example-app-42"}],
 "release":[],                     // with "deadlock": what this agent has to release, each a resource
 "since":"...","asked_at":"...","expires_at":"..."}
```

- **One per agent and lease class with scope, or card and workload.** The name is the hash of
  `["lease", class, scope, owner, epic_id]` or `["gpu", pool, target, owner, epic_id]`, made as for claims.
- **`since`** stays while the agent keeps asking. It is the place in the line.
- **`expires_at`** is 10 minutes after the last request. For a pending change it is that of the claim.
- **It ends** when the request is granted, when the agent releases that resource, or when it expires.
  `lease release` and `gpu release` also end a wait of an agent that holds nothing, and then exit with 0.
  Renewing one emulator does not end the wait for another one.
- **A pending change claim without a file** was made by the installed version. It counts as a wait since
  its `acquired_at`.
- After every `lease` and `gpu` command that changes something, the files of all waits are brought up to
  date, so that readers see the new blockers. Only those that changed are written.
- `lease reap` removes expired files, and those without a valid wait after 60 seconds.

## Who blocks a request

| `reason` | Request | `blocked_by` | `until` |
| --- | --- | --- | --- |
| `device` | The emulator is leased to another holder | That holder | `all` |
| `full` | No slot of the class and scope | Every holder, for emulators also the caller itself | `any` |
| `space` | `--need` of a temp database | The other holders, if their reservations are what is missing. Else nobody | `any` |
| `change` | `gpu use` while another holder changes the workload, or is next to | That holder | `all` |
| `loading` | `gpu use` while the first user loads it | The holders that load it | `any` |
| `no-room` | `gpu use --need` that does not fit | The other holders on the card, if it does not even fit without the workloads that only the caller or nobody claims. Else nobody | `any` |
| `in-use` | `gpu change` | Every other holder on the program, use and change | `all` |
| `turn` | It is free, but others asked before | Those | `other` |

`other` means that it can also end without them, and never counts for a deadlock. So does every request
without a blocker, and a slot that is taken by a directory without a valid lease.

## The check

An agent **can go on** when it does not wait, or when each of its waits can end: with `all`, every blocker
can go on, with `any`, one of them, with `other`, always. Agents for which this never becomes true are
stuck. The request of the caller is a deadlock when the caller is stuck and a path over stuck agents leads
back to it. A circle that the caller is not part of is not for it to solve, so it gets exit 3.

- Waits with the state `deadlock` do not count: that agent was told to release, and the others wait for it.
- A GPU wait for `loading` or `no-room` is measured again when it matters.
- `epic-gate` decides while it holds both locks, `.leases.lock` and then `.gpu.lock`. The installed version
  takes one of them, so it can neither change anything in between nor block the other way round.

The refusal exits with 4. Its error names each step of the circle and the command that releases.
`data.deadlock` is `{cycle, release}`: `cycle` has `{owner, epic_id, waits_for}` for each agent, starting
with the caller, and `release` is what it holds that the agent before it in the circle waits for. The wait
is stored with the state `deadlock`. A pending change claim of the caller on that workload is removed, as
it would keep others out. Asking again before releasing gets the same answer. After the release, its next
request is an ordinary one, at its old place.

## Turns

Who asked first is first. `since` of the wait decides.

- **Leases with a count:** a new request is refused with `turn` when there are not more free slots than
  waits that are older.
- **Space on `/tmp` and on a card:** what older waits need is kept free for them, but only while leases or
  claims are what they wait for, or while the waiter itself holds a change on that card. Otherwise one large
  request for space that never comes would stop everybody.
- **GPU workload:** a use that was asked for before a change goes first, also when the change is pending.
  Of two changes, the older one goes first.
- **Never for an agent that waits for the caller:** it could not take its turn, so the caller goes on.
- Turns only count between requests that this version made. Renewals are never refused for one.
- An agent that stops asking loses its place after 10 minutes.

## Holding while waiting

For holders that the gate cannot match: when an agent has asked for something for 60 minutes without a
break, it can no longer renew what it holds. It gets exit 4 and can either release that, or stop waiting
with `lease release` or `gpu release` of what it waits for. What it holds stays valid until it expires.

## Kaiba

- `WorldSnapshot` gets `waits: WorldWait[]`: the live files, with `id` (the file name without `.json`).
  Blockers that no longer hold what is waited for are left out. Kaiba never writes there.
- `src/shared/host-waits.ts` finds the circles in them with the same rules. It also counts the waits with
  the state `deadlock`, as those are the ones to show, and so shows a circle before the gate is asked again.
- **World page:** a card "Waiting" above the columns, over the whole width. Nothing is waited for: one quiet
  line. Otherwise one row per wait, the oldest first: who, for what, held by whom, since when, the place in
  the line. A holder that waits itself is followed to what it waits for, so a chain reads from left to
  right. A circle is one block above the rows with every agent, what it holds and what it wants, and the
  one sentence that matters: who has to release what.
- **Leases and GPU memory:** each lease and workload that somebody waits for says how many wait.
- **Alerts:** `host:deadlock:<agents>`, critical, with what has to be released. `host:starved:<wait>`, a
  warning, when a wait is older than 30 minutes and not part of a circle. Each is one alert for as long as
  it lasts, and a dismissed one stays dismissed.
- **Canvas and inspector (#156):** a node whose agent has a live wait at the gate shows it like the other
  waits, with the holder as `target` when it is a node of the epic. It never becomes stuck by itself, as the
  agent asked within the last 10 minutes, and so gets no message. An event that says the same keeps its ID.
- Waits change often, so the page moves with the existing world stream. No new stream message.

## Rules for agents

- Exit 4: release what the error names, then ask again. Never wait.
- Take several resources in this order: `emulators`, `heavy-tmp-db`, GPU workloads by card and then name,
  `repo-migration`, `repo-release`. The merge lock is last, as everybody needs it and nobody for long.
- Ask again at least every 5 minutes, and stop waiting with a release when it is no longer needed.
- One identity for everything, see above.

## Also fixed

- #158: memory that was freed under a held change is kept for its holder (a turn). `gpu change` says
  `renewed: false` when a pending claim becomes held.
- #166: no "In use without a claim" for a workload that was claimed when it last worked. The rules say that
  `--need` is the total of all databases of a holder, and that only `/tmp` is measured.
- #148: the rule in `babysit` says to renew, and that an emulator of `emu-pool` needs no second lease.

## Not included

Forcing a release, stopping a process, new event kinds (older readers refuse them), and waits in a replay.
