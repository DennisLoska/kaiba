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
- **Blockers are computed, never trusted from a file.** A stored name is out of date as soon as another
  agent releases. The same function that decides about a request decides about the stored requests of others.
  The file has the last result only for readers.
- **Take away what busy agents hold, and look what is left.** That is the one rule for "any of three
  emulators", "all users of a workload" and "enough memory", without a case for each.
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
 "blocked_by":[{"owner":"child:44","epic_id":"example-app-42"}],
 "deadlock":null,                  // or {"cycle":[...],"release":[...]}, see "The check"
 "since":"...","asked_at":"...","expires_at":"..."}
```

- **One per agent and lease class with scope, or per agent, card, workload and claim type.** The name is the
  hash of `["lease", class, scope, owner, epic_id]` or `["gpu", type, pool, target, owner, epic_id]`, made as
  for claims.
- **`since`** stays while the agent keeps asking. It is the place in the line.
- **`expires_at`** is 10 minutes after the last request. For a pending change it is that of the claim. A
  `no-room` wait lives at least as long as a change claim of its agent on that card: draining a workload
  takes time, and the agent only repeats the change meanwhile.
- **It ends** when what was asked is granted, when the agent gives it up, or when it expires. A renewal that
  grants less ends nothing: one of another emulator, of a temp database without the larger `--need`, or of
  a use while the agent waits to change. A new claim on a workload ends both waits for it, but not that for
  a change that is still pending.
- **Giving up:** `gpu release` ends the waits for the workload. `lease release` ends the wait for the class
  and scope if the agent holds nothing there. For emulators, `--device D` ends the wait for D if D is not
  held. Each exits with 0 then. A wait for an emulator without a name, of an agent that holds another
  one, can only expire, so that nobody releases a running emulator by mistake.
- **A pending change claim without a file** was made by the installed version. It counts as a wait since
  its `acquired_at`.
- A command writes only the waits of its caller.
- `lease reap` removes expired files, and those without a valid wait after 60 seconds. `lease list` has the
  live ones in `data.waits`.

## Who blocks a request

| `reason` | Request | `blocked_by` |
| --- | --- | --- |
| `device` | The emulator is leased to another holder | That holder |
| `full` | No slot of the class and scope | Every holder, for emulators also the caller itself |
| `space` | `--need` of a temp database | The other holders. Nobody, if it does not fit without them and their databases either |
| `change` | `gpu use` while another holder changes the program, or is next to | That holder |
| `loading` | `gpu use` while another holder loads the workload | The holders that load it |
| `no-room` | `gpu use --need` that does not fit | The other holders on the card. Nobody, if it fits once the workloads are gone that nobody claims |
| `in-use` | `gpu change` | Every other holder on the program, use and change |
| `turn` | It is free, but others asked before | Those |

A program can be on two cards, see section 2.6 of the contract. Memory is counted per card.

## The check

Agents without a wait can go on. Take away all that they hold. An agent can go on when each of its requests
would be granted in what is left, turns ignored. Repeat until nothing changes. The others are **stuck**.

- What cannot be measured counts as granted. So does a slot taken by a directory without a valid lease,
  and a request that no holder blocks.
- Nobody knows whose files are on `/tmp`. With a holder of `heavy-tmp-db`, as much of them goes as it
  reserved. Else the files of a filled database would hide a circle.
- Without its holders, the memory of a workload counts as free. So does that of a workload that nobody
  claims, or on which the asking agent holds a change. What it only uses itself stays.
- All waits of an agent that was told to release are ignored: the others wait for it, and it will let go.

The request is a deadlock when the caller is stuck and its blockers lead back to it over stuck agents. A
circle that the caller is not part of is not for it to solve, so it gets exit 3. An agent that blocks only
itself gets exit 4 for a lease of `emulators`, and 3 for GPU memory, where `gpu change` solves it.

`epic-gate` decides while it holds both locks, `.leases.lock` and then `.gpu.lock`. The installed version
takes only one at a time, so it can neither change anything in between nor block the other way round.
A lease command measures the GPUs only after a refusal, and only if somebody waits with `no-room` or
`loading`, or for a workload that is claimed on two cards. Otherwise a hanging `nvidia-smi` would stop
every release on the host.

The refusal exits with 4. Its error names each step of the circle and the command that releases, and says to
finish or release. `data.deadlock` is `{cycle, release}`: `cycle` has `{owner, epic_id, resource}` for each
agent, starting with the caller, where `resource` is what it waits for and the next one holds. `release` is
what the caller holds that the last one waits for, each a `resource`. The wait is stored with the state
`deadlock` and the same object. A pending change claim of the caller on that workload is removed, as it
would keep others out. Asking again before releasing gets the same answer. Any release by this agent sets its
waits back to `waiting` at their old place, except a wait for the released workload itself.

## Turns

Who asked first is first. `since` of the wait decides. A turn is only looked at when the request would be
granted otherwise, and never for a renewal.

- **An older wait has a turn only if it would be granted now.** A free slot is not kept for an agent that waits
  for a device that is in use.
- **A new request is refused with `turn`** when it would be granted, but not any more after all older waits that
  have a turn were served. A change is then not written as pending, as that would keep those out.
- **Space on `/tmp` and on a card** is kept for an older wait only once that is 15 minutes old, and then even
  if it does not fit yet, as long as another holder is in the way. Small loads may fill the gaps until
  then, and nobody is overtaken forever.
- **Memory that an agent frees under a held change** is kept for its `no-room` wait at once, before every other.
- **GPU program:** a use that was asked for before a change goes first, also when the change is pending.
  Of two changes, the older one goes first, unless the other one is pending already.
- **Never for an agent that is stuck while the caller waits:** it could not take its turn. Here, and only here,
  a stored `turn` also needs those before it to go on.
- Turns bind only requests of this version. An agent that stops asking loses its place after 10 minutes.

## Holding while waiting

For agents that the gate cannot match: who has asked for something for 60 minutes without a break can no
longer renew what it holds and another live wait is for, and after 120 minutes nothing that it holds. It gets
exit 4 and can release that, or stop waiting and renew. What it holds stays valid until it expires.
`data.deadlock` is null then.

## Kaiba

- `WorldSnapshot` gets `waits: WorldWait[]`, the live files with `id`, the file name without `.json`.
  `blocked_by` for a lease is who holds it now, and for a GPU the stored names that still hold something
  there. `deadlock` becomes null once an agent of the circle no longer waits, or the next one no longer
  holds what it waits for. Kaiba never writes there.
- **World page:** a card "Waiting" above the columns, over the whole width. Nothing is waited for: one quiet
  line. Otherwise one row per wait, the oldest first: who, for what, held by whom, since when, the place in
  the line. A holder that waits itself is followed to what it waits for, so a chain reads from left to
  right. A circle is one block above the rows with every agent, what it holds and what it wants, and the
  one sentence that matters: who has to release what.
- **Leases and GPU memory:** each lease and workload that somebody waits for says how many wait.
- **Alerts:** `host:deadlock:<wait>`, critical, with what has to be released, once the circle is there for
  2 minutes, as an agent that follows the rules is faster. `host:starved:<wait>`, a warning, when a
  wait is older than 30 minutes and not part of a circle. Each is one alert for as long as it lasts, and a
  dismissed one stays dismissed.
- **Canvas and inspector (#156):** a node whose agent has a live wait at the gate shows it like the other
  waits, with the holder as `target` when it is a node of the epic. It never becomes stuck by itself, as the
  agent asked within the last 10 minutes, and so gets no message. An event that says the same keeps its ID.
- The page moves with the existing world stream. No new stream message.

## Rules for agents

- Exit 4: finish or release what the error names, and also all that comes later in the order below than the
  first thing that is still needed. Then take it again in that order. Never wait. Who gives back only what
  is named can close one circle after the other with the same agents: a simulation found two that never
  finished. With this rule each agent is told about once.
- Take several resources in this order: `emulators`, `heavy-tmp-db`, GPU workloads by card and then name,
  `repo-migration`, `repo-release`. The merge lock is last, as everybody needs it and nobody for long.
- Ask again at least every 5 minutes. Give up what is no longer needed with a release.
- One identity for everything, see above.

## Also fixed

- #158: memory that was freed under a held change is kept for its holder (a turn). `gpu change` says
  `renewed: false` when a pending claim becomes held.
- #166: no "In use without a claim" for a workload that was claimed when it last worked. The rules say that
  `--need` is the total of all databases of a holder, and that only `/tmp` is measured.
- #148: the rule in `babysit` says to renew, and that an emulator of `emu-pool` needs no second lease.

## Not included

Forcing a release, stopping a process, new event kinds (older readers refuse them), and waits in a replay. A
circle that the installed version closed is found at the next request of this one.
