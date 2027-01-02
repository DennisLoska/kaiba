# Epic contract v1

The files, commands and API that `epic-gate`, the epic skills and Kaiba agree on.

**Frozen.** Any change to this document, or to the meaning of a fixture, needs its own PR.

| Part | Implemented by |
| --- | --- |
| Epic files and `epic-gate` | `bin/epic-gate` (Python 3 standard library) |
| SQLite, REST and SSE | `kaiba/server/` |
| Types, validation and fold | `kaiba/src/shared/` |
| Golden data for all of them | [`fixtures/`](#fixtures) |

General rules:

- JSON is UTF-8. A `.jsonl` file holds one compact object per line, and every line ends in `\n`.
- Every document carries `"v": 1`.
- Timestamps are UTC in the exact form `2026-01-02T03:04:05.678Z`, so they sort as text. The day must
  exist: `2026-02-30` is invalid.
- A commit SHA is always 40 lowercase hex digits, and a UUID is lowercase.
- A repo is `<owner>/<repo>` in lowercase.
- Writers emit only the fields listed here. Readers ignore fields they do not know.
- A `?` after a field name means it may be absent. `| null` means it is always present and may be null.

## 1. Paths

```text
<git-common-dir>/info/epics/<epic-id>/
  state.json  events.jsonl  hazards.jsonl  .lock
  handoffs/<issue-key>.json
  summary/executive-summary.json  summary/assets/<name>.{png,jpg,webp,svg}

${XDG_STATE_HOME:-~/.local/state}/agent-world/
  registry/<epic-id>.json            {v, epic_id, dir, repo, registered_at}
  imported/<epic-id>/                same layout, for import-github
  leases/<class>[__<encoded scope>]__<slot>.lock/lease.json  .leases.lock
  gpu/<32 hex digits>.json  .gpu.lock
  waits/<32 hex digits>.json         who waits for what, see section 2.7
  cpu/jobs/<12 hex digits>.{json,lock,cgroup}  the jobs of `run`, see section 2.8
  cpu/queue.json  cpu/settings.json  cpu/.lock
  procs/<12 hex digits>.{json,log}  procs/.lock  what `start` follows, see section 2.9
  tmp/<epic-id>/<issue-key>/.owner.json
  kaiba/kaiba.sqlite  kaiba/assets/<sha256>.<ext>

<host-root>/bin/epic-gate            installed copy, e.g. ~/.claude/bin/
```

`<git-common-dir>` is `git rev-parse --path-format=absolute --git-common-dir`, so every worktree of a
repo shares one epic directory.

**The registry is the only index.** `epic.started` and `import-github` write the entry, with `dir` as
an absolute path and `repo` as the parent issue's repo. Writing it again keeps `registered_at`. Every
`--epic E` finds its directory through `registry/E.json`, from any repo and any directory, and exits
with 2 when there is no entry. Kaiba polls only the registry, so it finds imported epics there too.

### Identifiers

| Name | Form | Example |
| --- | --- | --- |
| Epic ID | `<owner>-<repo>-<number>`, lowercase, `^[a-z0-9][a-z0-9._-]{0,63}$` | `example-app-42` |
| Issue key | `<number>` in the parent repo, `<owner>-<repo>-<number>` in any other, same pattern | `43`, `example-docs-7` |
| Node ID | `<node type>:<slug>`, the slug has the same pattern | `issue:43`, `phase:discovery` |
| Edge ID | `<node ID>-><node ID>` | `issue:43->issue:44` |
| Asset name | `^[a-z0-9][a-z0-9._-]{0,99}\.(png\|jpg\|webp\|svg)$`, without `..` | `dashboard-light.svg` |

- The epic ID is used unchanged in paths and URLs.
- The slug of an `issue` node is its issue key. `handoffs/<issue-key>.json`, `child:<issue-key>` and
  `--issue` use the same key.
- The state of a cross-repo epic lives in the repo of the parent issue. Each node carries its own `repo`.

## 2. Events and state

**`state = fold(events)`, and the fold is an RFC 7386 JSON Merge Patch.** There are no reducers per
event kind. Replay is the same fold stopped at event N, so it cannot drift from the live state.

```python
def merge_patch(target, patch):
    if not isinstance(patch, dict):
        return patch
    result = dict(target) if isinstance(target, dict) else {}
    for key, value in patch.items():
        if value is None:
            result.pop(key, None)
        else:
            result[key] = merge_patch(result.get(key), value)
    return result

def fold(events):
    state = {"epic": {}, "nodes": {}, "edges": {}}
    for event in events:
        state = merge_patch(state, event["patch"])
        state.update(v=1, epic_id=event["epic_id"], seq=event["seq"], updated_at=event["ts"])
    return state
```

- `patch` holds the top-level keys `epic`, `nodes` and `edges`, and nothing else. Each is an object. A
  single node or edge may be null, which deletes it.
- Only `patch`, `epic_id`, `seq` and `ts` affect the state. Every other event field is for display.
- Null deletes a key, so the state never contains null. **Absent means unknown.**
- Arrays are replaced as a whole. A null inside an array would survive the fold, so a patch with one
  is invalid.
- Before `epic-gate` appends an event, it checks the event and the state that the fold gives. If either
  is invalid, it exits with 2 and writes nothing.
- Compare states as parsed JSON. Key order carries no meaning.

### 2.1 Event

```jsonc
{"v":1,"id":"<uuid>","epic_id":"example-app-42","seq":17,"ts":"2026-01-02T03:04:05.678Z",
 "kind":"council.finished","actor":"council","target":"child:43","node":"issue:43",
 "severity":"info","summary":"Round 1 PASS","provenance":"live",
 "patch":{"nodes":{"issue:43":{"council":{"round":1,"verdict":"PASS","head_sha":"<40 hex>"}}}},
 "data":{"round":1}}
```

`target` and `node` may be absent. Every other field is required. `patch` and `data` may be `{}`.

| Field | Allowed values |
| --- | --- |
| `kind`, paired | `scout architect wave council ci release deploy acceptance`, each with `.started` and `.finished` |
| `kind`, single | `epic.started epic.phase epic.closed child.launched child.checkpoint child.stalled child.finished pr.opened pr.merged gate.passed gate.failed lease.acquired lease.released lease.reaped hazard.opened hazard.resolved handoff.written summary.published note` |
| `actor`, `target` | `user coordinator scout architect council ci github host child:<issue-key>` |
| `severity` | `info warn error critical` |
| `provenance` | `live backfill imported-github` |

- `seq` starts at 1 and has no gaps. It is assigned under `flock` on `.lock`.
- The event line is written before `state.json` is atomically replaced. `state.json` can always be
  rebuilt from the events. If its `seq` is behind, the next emit repairs it.
- `ts` never decreases. Backfilled events precede the first live event.
- A `.finished` event closes the latest open `.started` event of the same kind and `node`. Without a
  `node`, `target` is compared instead.
- An unchanged watchdog tick emits nothing.

`data` is free-form, but these keys have a fixed meaning. Any of them may be null.

| Kinds | Keys of `data` |
| --- | --- |
| `wave.*` | `wave` |
| `council.*` | `round` |
| `pr.*` | `number` |
| `gate.*` | `gate` (`pre-council` or `pre-merge`), `head_sha` |
| `lease.*` of a lease | `class`, `scope`, `slot`, `owner` |
| `lease.*` of a GPU claim | `type`, `pool`, `target`, `owner` |
| `hazard.*` | `hazard_id` |
| `handoff.written` | `status` |
| Any, by `child:<issue-key>` | `waits_on`: what the agent waits for, until its next event. `{kind, node?, class?}`, where `kind` is one of `child ci lease gpu cpu user coordinator unknown`, `node` another node of the epic, or a list of them, and `class` a lease class. A wait for several nodes ends when all of them are passed, merged or skipped |

### 2.2 State

```jsonc
{"v":1,"epic_id":"...","seq":17,"updated_at":"...",
 "epic":{"title","repo","issue","url","status","phase","risk_tier?","default_branch?",
         "orchestrator_url?","safety_tag?","final_sha?","started_at?","closed_at?","provenance",
         "charter?":{},"baselines?":{}},
 "nodes":{"issue:43":{"type","label","status","wave?","repo?","url?","role?","model?","owned_paths?":[],
          "started_at?","ended_at?","activity?",
          "thread?":{"url","status"},
          "pr?":{"number","url","head_sha","merge_sha?","state"},
          "council?":{"round","cap?","verdict?","head_sha?","seats?":[{"seat","model","vote?"}]},
          "ci?":{"state","url?","head_sha?"}}},
 "edges":{"issue:42->issue:43":{"kind":"depends_on"}}}
```

| Field | Allowed values |
| --- | --- |
| Epic `status` | `planned active blocked closed failed` |
| Epic `phase` | A slug. The standard ones, in order: `charter discovery blueprint execution release deploy acceptance closeout`. Readers show any other slug as it is |
| Epic `risk_tier` | `T1 T2 T3` |
| Node `status` | `pending running waiting passed merged failed blocked skipped` |
| Node `type` | `phase scout architect issue release deploy acceptance` |
| Edge `kind` | `depends_on feeds gates` |
| `pr.state` | `open merged closed` |
| `council.verdict`, handoff `council.verdict` | `PASS FAIL SKIPPED` |
| Seat `vote` | `PASS FAIL` |
| `ci.state` | `pending passed failed none`. `none` means the repo has no applicable workflow |

- `epic.issue`, `pr.number`, `council.round` and `council.cap` are integers from 1, `wave` from 0.
- `final_sha`, `head_sha` and `merge_sha` are commit SHAs, never shortened.
- `epic.orchestrator_url` is the T3 Code thread of the epic's one coordinator,
  `t3-thread://v2/<environment>/<thread>`. A coordinator that takes over overwrites it. It is absent
  without T3 Code and in older epics.
- `epic.charter` and `epic.baselines` are free-form objects for display.
- Terminal node statuses are `passed merged failed skipped`.
- The first event is `epic.started`. Its patch sets every required `epic` field.
- The first patch that names a node sets its `type`, `label` and `status`.
- `pr` is the latest PR of the node. Its handoff lists all of them.
- An edge points from the node that comes first to the node that needs it.

### 2.3 Hazard

`hazards.jsonl`, one per line:

```jsonc
{"v":1,"hazard_id":"<uuid>","epic_id":"...","ts":"...","category":"<slug>",
 "severity":"info|warn|error|critical","status":"open|resolved","node":"issue:43",
 "summary":"...","evidence":{},"mitigation":"..."}
```

`node` and `mitigation` are `string | null`. To update or resolve a hazard, append a complete line with
the same `hazard_id`. The last line wins. The severity of a hazard stays, but its `hazard.resolved`
event has the severity `info`.

### 2.4 Handoff

`handoffs/<issue-key>.json`:

```jsonc
{"v":1,"epic_id":"...","issue":"43","repo":"example/app","status":"ready|blocked|interrupted",
 "thread_url":"t3-thread://...","prs":[
   {"number":51,"url":"...","head_sha":"<40 hex>",
    "verification":[{"cmd":"...","exit_code":0,"summary":"..."}],
    "council":{"round":1,"verdict":"PASS","head_sha":"<40 hex>"},
    "ci":{"state":"passed","url":"..."},
    "backlog":["..."]}],
 "blockers":["..."],"resources_released":true,"notes":"...","ts":"..."}
```

- `prs` holds **at most 2** entries.
- `issue` is the issue key as a string.
- `thread_url`, `council` and `ci.url` may be null.

### 2.5 Lease

A lease is a directory below `leases/`, created with an atomic `mkdir`, with a `lease.json` in it:

```jsonc
{"v":1,"class":"repo-release","scope":"example/app","slot":0,"owner":"coordinator",
 "epic_id":"example-app-42","pid":null,
 "acquired_at":"...","renewed_at":"...","expires_at":"..."}
```

| Class | Scope | Capacity |
| --- | --- | --- |
| `emulators` | null | 3 |
| `heavy-tmp-db` | null | by size, see below |
| `repo-release` | a repo, required | 1 per repo |
| `repo-migration` | a repo, required | 1 per repo |

- There are no other classes. GPU memory is claimed per workload, see section 2.6. `<class>:<scope>` is
  the short form for text and for `capacity`.
- `slot` counts from 0 to the capacity minus 1. For `heavy-tmp-db` it is the lowest free number.
- `device?: string | null` is only in leases of `emulators`: `emulator-<port>`, the serial that
  `adb devices` shows. It is null or absent when the holder did not name the device. A holder has one
  lease per device, and at most one live lease in total names a device.
- `need_bytes?: number` is only in leases of `heavy-tmp-db`: the size that the database will have. Without
  it, a lease counts as 2 GiB.
- The directory name has the scope percent-encoded, as by `urllib.parse.quote(scope, safe="")`:
  `repo-release__example%2Fapp__0.lock`. Readers take every value from `lease.json`. The name only
  counts when there is no valid one, see below.
- `AGENT_WORLD_CAP_<CLASS>` overrides a capacity with an integer from 1. The class is in uppercase with
  `_` for `-`: `AGENT_WORLD_CAP_REPO_RELEASE`. For a class with a scope it applies to each scope, and for
  `heavy-tmp-db` it has no effect.
- A lease is stale from `expires_at` on. `pid` is only a hint and never makes a lease stale: agents call
  the CLI from short-lived shells.
- A stale lease keeps its slot and counts as used until it is reaped. When no slot is free,
  `lease acquire` first reaps the stale leases of its own class and scope.
- A process may die between the `mkdir` and the `lease.json`. A directory without a valid `lease.json`
  counts as used by the class and scope in its name, and is reaped like a stale lease once its mtime is
  60 seconds old. Kaiba counts it in `capacity` and leaves it out of `leases`.
- A directory may hold a lease of a class that this version does not know, left by an older version or
  made by a newer one. Readers ignore it. `lease reap` removes it once the `expires_at` in its own
  `lease.json` has passed, and never before.
- `owner` is any string of 1 to 100 characters, usually an actor of section 2.1.
- **A lease of `heavy-tmp-db` reserves space, not a slot.** The temp directory is `AGENT_WORLD_TMP_PATH`,
  else `/tmp`. Its **limit** is 80% of the size of that file system, rounded down, because systemd lets one
  user fill no more. **Reserved** is the sum of `need_bytes` of all leases of the class, also stale ones,
  and 2 GiB for each directory without a valid `lease.json`. A new lease is admitted when its size fits
  into limit minus used minus reserved. A database that is filled already counts in both, which can refuse
  too early but never too late. There was a fixed count of 2 before. It did not measure what it was there
  to prevent, which is a full temp file system.
- **The holder is `owner` and `epic_id` together.** Leases are shared by the whole host, and every epic
  has a `coordinator`. Renewing, releasing and the lease check of `pre-merge` compare both, and without
  `--epic` the `epic_id` is null. An owner without an epic must be unique on the host, such as a thread
  ID. An agent uses the same pair for every lease and claim, else nothing can see that it is one agent:
  `child:<key>` or `coordinator` with the epic, or a thread ID without one.

**`emu-pool`** is a separate tool for Android emulators. Nothing here ever writes to its directory.
`AGENT_WORLD_EMU_POOL_DIR` names it. When that is unset or missing, there are no `emu-pool` leases. Each
of its leases is a `leases/slot-<n>.lock/lease.json` with `slot`, `worktree`, `holderPid`, `acquiredAt`,
`lastHeartbeatAt` and `ttlMs`, and becomes a lease of the class `emulators`:

| Field | Value |
| --- | --- |
| `slot` | `slot`, which counts from 1 there |
| `owner` | The last path segment of `worktree`, or `emu-pool` without one |
| `scope`, `epic_id` | null |
| `device` | `serial`, else `emulator-<port>`, else null |
| `acquired_at` | `acquiredAt` |
| `expires_at` | `lastHeartbeatAt` (or `acquiredAt`) plus `ttlMs` (or 30 minutes) |
| `stale` | Expired, or `holderPid` is set and that process is gone |

Live `emu-pool` leases count as used `emulators`. Stale ones do not, because that pool reaps them itself.

**An emulator can run without a lease** when it was started outside the gate, when its lease expired or was
released too early, or when its holder is gone. Leases do not stop that, and nothing here ever stops an
emulator. Kaiba shows it, see `observed` in section 5.

### 2.6 GPU claim

A claim is on the memory that one **workload** holds on one graphics card, not on the card. A workload
is any program. `use` is for working with what is loaded, or for loading it, and any number of holders
share it. `change` is for unloading, reloading, freeing memory or restarting, and needs the workload for
itself.

**Claims coordinate agents that cooperate. They are not a security boundary:** a program that never asks
is not stopped, only noticed.

Each claim is one file in `gpu/`. Only `epic-gate` writes there, atomically and under a `flock` on
`.gpu.lock`, which it also holds while it measures and decides. It takes `.leases.lock` before that one,
see section 2.7:

```jsonc
{"v":1,"type":"use","pool":"0000:01:00.0","target":"example-render","owner":"child:43",
 "epic_id":"example-app-42","need_bytes":null,"measured_bytes":17179869184,
 "acquired_at":"...","renewed_at":"...","expires_at":"..."}
{"v":1,"type":"change","pool":"0000:01:00.0","target":"example-render","owner":"coordinator",
 "epic_id":"example-app-42","state":"pending","reason":"no-room","note":"...",
 "acquired_at":"...","renewed_at":"...","expires_at":"..."}
```

| Field | Allowed values |
| --- | --- |
| Claim `type` | `use change` |
| Change `state` | `pending held`. `pending` waits for other holders to release, and lets no new one in, except for one that asked before it |
| Change `reason` | `no-room reconfigure wedged`: what is needed does not fit, other settings are needed, or it does not respond |

- `pool` is the ID of the card and `target` the name of the workload, both as measured below. `note` is
  text for people and not blank.
- The file name is the first 32 hex digits of the SHA-256 of the compact JSON array
  `[type, pool, target, owner, epic_id]` in UTF-8, plus `.json`. Readers take every value from the file.
  They ignore symlinks, names that start with a dot, and files that are not a valid claim.
- The holder is `owner` and `epic_id` together, as for leases.
- A claim is over from `expires_at` on, and readers ignore it from then on. Every `gpu use`, `gpu change`
  and `gpu release` removes expired claims, and so does `lease reap`, which also removes files without a
  valid claim once their mtime is 60 seconds old.
- A program can have memory on several cards. A workload counts as **one program** on two cards when a
  process is on both, when neither card shows a process of that name, or when the processes of one of
  them are unknown. A change claim on one of them then waits for the use claims on the other and lets no
  new one in there. Memory stays per card.
- `need_bytes` is the size that the whole workload has when it is loaded, or null. What is **reserved**
  for a workload is the largest `need_bytes` of its live use claims minus its measured memory (nothing
  when that is unknown), and never below 0. Its users load it once, so it counts once.
- `measured_bytes` is the largest measurement when the claim was made or renewed, or null while there
  was none. Under a held change claim of the same holder, a renewal sets it to the current one.
- A use claim with `measured_bytes` is **changed** when its workload is `gone`, or is `shrunk` to less
  than half of that. It is not when the memory of the card's programs is unknown, nor while a change
  claim on the workload is held. Servers also free memory on their own, so this never says who did it.

#### Measurement

`epic-gate` and Kaiba both measure by these rules, and `fixtures/gpu-host/` holds them together. What
cannot be read is null or `measured: false`, never zero.

| Input | Default | `epic-gate` | Kaiba |
| --- | --- | --- | --- |
| Processes | `/proc` | `AGENT_WORLD_PROC_DIR` | `KAIBA_PROC_DIR` |
| Cards | `/sys/class/drm` | `AGENT_WORLD_DRM_DIR` | `KAIBA_DRM_DIR` |
| `nvidia-smi` | from `PATH` | `AGENT_WORLD_NVIDIA_SMI` | `KAIBA_NVIDIA_SMI` |

With another directory for processes and no path for `nvidia-smi`, `nvidia-smi` never runs. It gets 5
seconds, and is then killed with SIGKILL and counts as failed.

**Cards.** The ID is the PCI address in lowercase, with a domain of four digits: `0000:03:00.0`.

- `nvidia-smi --query-gpu=pci.bus_id,name,memory.total,memory.used` reports its cards, in MiB. A value
  that is not a number is null.
- Every `card<N>` of the DRM directory with a `PCI_SLOT_NAME` in `device/uevent` is a card.
  - Vendor `0x10de` is covered by `nvidia-smi`. When that does not report it, it is listed with null
    values and `measured: false`.
  - The others have `mem_info_{vram,gtt}_{total,used}`, and a missing file makes that value null. A card
    is **unified** when its GTT total is larger than its VRAM total and there is neither a
    `mem_busy_percent` nor a `pcie_bw`, which only discrete cards have. The memory of a unified card is
    VRAM plus GTT, that of others is VRAM only.
  - One with an unknown total is listed only when a workload or a live claim is on it.
- The name is that of `nvidia-smi`, else `product_name`, else for a unified card `AMD ` and the part of
  `model name` in `cpuinfo` from `Radeon` on, else `GPU <id>`.

**Memory per process.**

- `nvidia-smi --query-compute-apps=gpu_bus_id,pid,used_memory`, in MiB. When the query fails, or a line
  has no number for the memory, that card has `measured: false`.
- For the other cards, every `/proc/<pid>/fd/<n>` that links below `/dev/dri/` has a
  `/proc/<pid>/fdinfo/<n>`. Each pair of `drm-pdev` and `drm-client-id` counts once, for the lowest PID
  that has it. Per region it is `drm-resident-<region>`, else `drm-memory-<region>`, in bytes or with
  `KiB`, `MiB` or `GiB`. The regions are `vram` and `local`, each with optional digits, and `gtt` for a
  unified card and one with an unknown total. What cannot be read is skipped.
- Without a readable process directory, every card has `measured: false`.
- A card with `measured: false` has no workloads, except for those with a live claim.

**Workloads.** The processes of a card with the same name are one workload, and their memory is added
up. The name is the first of these that is not empty after removing characters that cannot be printed,
trimming, and cutting to 100 characters. No other argument is ever shown:

1. The last path segment of the value of `--model X` or `--model=X`, without `.gguf` in any case.
2. The last path segment of the working directory, without ` (deleted)` at its end. Not for `/`, the
   home directory, or a directory directly below `/home` or `/Users`.
3. The last path segment of the first word of `argv[0]`.
4. `unknown`

Workloads below 256 MiB are not listed, unless a live claim is on them. They sort by size in steps of
256 MiB (rounded half up), largest first, then by name.

### 2.7 Wait

Whenever `epic-gate` refuses a lease or a claim with exit 3 or 4, it writes down who waits for what. Each
wait is one file in `waits/`. Only `epic-gate` writes there, atomically and while it holds both
`.leases.lock` and `.gpu.lock`, taken in this order. A command writes only the waits of its caller:

```jsonc
{"v":1,"owner":"child:43","epic_id":"example-app-42",
 "resource":{"kind":"lease","class":"emulators","scope":null,"device":null,"need_bytes":null},
 "state":"waiting","reason":"full","blocked_by":[{"owner":"child:44","epic_id":"example-app-42"}],
 "deadlock":null,"since":"...","asked_at":"...","expires_at":"..."}
{"v":1,"owner":"child:44","epic_id":"example-app-42",
 "resource":{"kind":"gpu","type":"change","pool":"0000:01:00.0","target":"example-render","need_bytes":null},
 "state":"deadlock","reason":"in-use","blocked_by":[{"owner":"child:43","epic_id":"example-app-42"}],
 "deadlock":{"cycle":[{"owner":"child:44","epic_id":"example-app-42","resource":{...}},
                      {"owner":"child:43","epic_id":"example-app-42","resource":{...}}],
             "release":[{"kind":"lease","class":"emulators",...}]},
 "since":"...","asked_at":"...","expires_at":"..."}
```

| Field | Value |
| --- | --- |
| `resource` | What was asked for. `class`, `scope` and `device` as in a lease, `type`, `pool` and `target` as in a claim. `need_bytes` is the size that was asked for, or null. All fields of its `kind` are always there |
| `state` | `waiting`, or `deadlock` when the agent was told to release something |
| `reason` | See the table below |
| `blocked_by` | Who was in the way at `asked_at`, sorted by `owner` and then `epic_id`. It is for readers: `epic-gate` works it out again each time. Empty when no holder is in the way |
| `deadlock` | Null, except with the state `deadlock`. `cycle` starts with this agent. The `resource` of each is what it waits for and the next one holds. `release` is what this agent holds and the last one waits for |
| `since` | When the agent asked first. It stays while the agent keeps asking, and is the place in the line |
| `asked_at` | When it asked last |
| `expires_at` | 10 minutes after `asked_at`. For a pending change that of the claim. With the reason `no-room` at least that of the latest live change claim of its agent on that card |

- The file name is made as for claims, from `["lease", class, scope, owner, epic_id]` or
  `["gpu", type, pool, target, owner, epic_id]`. So an agent has one wait per lease class and scope, and
  one per card, workload and claim type.
- Readers ignore the same files as for claims, and every wait from its `expires_at` on. `lease reap`
  removes expired ones, and files without a valid wait once their mtime is 60 seconds old.
- A pending change claim without a wait was made by an older version. It counts as a wait since its
  `acquired_at`.

| `reason` | Request | `blocked_by` |
| --- | --- | --- |
| `device` | The emulator is leased to another holder | That holder |
| `full` | No slot of the class and scope | Every holder, for `emulators` also the agent itself |
| `space` | `--need` of a temp database | The other holders. Nobody, if it does not fit without them and their databases either |
| `change` | `gpu use` while another holder changes the program, or is next to | That holder |
| `loading` | `gpu use` while another holder loads the workload | The holders that load it |
| `no-room` | `gpu use --need` that does not fit | The other holders on the card. Nobody, if it fits once the workloads are gone that nobody claims |
| `in-use` | `gpu change` | Every other holder on the program, use and change |
| `turn` | It is free, but others asked before | Those |

**A wait ends** when what was asked for is granted, when the agent gives it up, or when it expires.

- A renewal that grants less ends nothing: that of another emulator, of a temp database without the larger
  `--need`, or of a use while the agent waits to change. A new claim on a workload ends the waits of its
  holder for it, except that for a change that is still pending.
- `gpu release` gives up the waits for the workload. `lease release` gives up that for the class and scope
  when the agent holds nothing there, and with `--device` that for this device when it is not held.

**A deadlock** is a circle of agents that wait for each other. To find it, take away everything that the
agents without a wait hold, and then again and again what those hold whose requests would all be granted
in what is left. Turns do not count for that, and neither do requests that no holder blocks or that
nothing can measure. The memory of a workload without a holder is free then, and so is that of one that
the asking agent changes. Who is left is **stuck**. A request is refused with exit 4 when its agent is
stuck and what blocks the request leads back to that agent. The others keep their place. The waits of an
agent that was told to release are ignored when others ask, so only one of a circle has to. Any release
by this agent sets its waits back to `waiting`. A pending change claim that would close a circle is
removed.

Who gives back only what the error names can close the next circle with the same agents, again and again.
So an agent also releases what comes later than the first thing that it still needs, and then takes all of
it in this order: `emulators`, `heavy-tmp-db`, GPU workloads, `repo-migration`, `repo-release`,
and the threads of `epic-gate run` last.

**Turns.** Who asked first is first, by `since`. A request that could be granted is refused with `turn` when it
could not be any more after those before it were served. This is only for something new, never for a
renewal.

- A wait has a turn only when it could be granted now. Space on the temp file system and on a card is
  kept for a wait only from 15 minutes after `since` on, and then also when it does not fit yet but
  would without other holders.
- What an agent frees under a held change claim is kept for its own wait for memory of that card at once.
- A use that was asked for before a change goes first, also when that change is pending already. Of two
  changes that are not pending yet, the older one goes first.
- An agent that could not go on while the caller waits has no turn.

**Holding while waiting** has a limit, for agents that cannot be matched. Once the oldest wait of an agent is
60 minutes old, it can no longer renew what another live wait is for, and after 120 minutes nothing at all.
That exits with 4. What it holds stays valid until it expires. Giving up the wait or releasing ends this.

### 2.8 CPU job

`epic-gate run` starts a command once the host has CPU threads for it. There is one queue per host and user.
Only `epic-gate` writes to `cpu/`, while it holds `cpu/.lock`, which it never takes together with another lock.

```jsonc
// cpu/jobs/<id>.json
{"v":1,"id":"0123456789ab","state":"running","class":"e2e","name":"bunx playwright","folder":"example-app",
 "owner":"child:43","epic_id":"example-app-42","device":null,"key":"<sha256>","ticket":7,
 "want":8,"least":4,"threads":6,"cpus":[0,1,2,3,4,5],"ceiling":"cgroup","cgroup":"/user.slice/.../kaiba-job-0123456789ab.scope",
 "pid":4711,"pid_start":123456,"boot_id":"...","since":"...","started_at":"...","left_at":null}
// cpu/queue.json, for readers
{"v":1,"threads":32,"reserve":8,"capacity":24,"services":12,"per_emulator":4}
```

| Field | Value |
| --- | --- |
| `state` | `waiting`, `running`, or `left` for a place that is kept |
| `name`, `folder` | What people see: the program and one plain word behind it or `--label`, and the name of the checkout. Never another argument |
| `owner`, `epic_id` | As in a lease, both nullable. Without `--owner` and `--epic`, they come from a `TMPDIR` below `tmp/<epic-id>/<issue-key>` |
| `key` | Says whether it is the same command of the same agent in the same directory |
| `ticket` | The place in the line |
| `want`, `least`, `threads` | The most it takes, what has to be free for it to start, and what it got. `threads` is null while it waits |
| `ceiling` | `cgroup`, `affinity` or `none`, see below. Null while it waits |
| `session?` | The process of the agent session that started it, as in section 2.9, or null for a job with `nohup` |
| `pid`, `pid_start`, `boot_id` | The process of `epic-gate run`. The start time is in clock ticks since boot, as in `/proc/<pid>/stat`, so a PID that was used again is never mistaken for it |

**Capacity** is the number of hardware threads minus a reserve, a quarter of them by default. `cpu set` changes
both for all agents. No environment variable does, as then two agents could count differently.

**Browser tests** can have a limit of their own, which is off by default: with `cpu set --browser-workers N`, all
`e2e` jobs of the host together get threads for at most N workers. One that waits for it lets other jobs pass.

| Class | Most | Least | Threads per worker |
| --- | --- | --- | --- |
| `unit` | 4 | 2 | 1 |
| `e2e` | 8 | 4 | 2 |
| `build` | 6 | 2 | 1 |
| `emulator` | 4 | 4 | 1 |

- **Order:** strictly first in, first out. The first job that does not fit holds back all others, so a large
  one cannot starve. A job gets what is free between its least and its most. Only one whose runner is
  suspended is passed over until it goes on.
- **Too large:** a job that needs more than there can be gets all there can be, and stderr says so.
- **Emulators** run until somebody stops them, so together they get at most half of the capacity. One that
  waits for another one to stop lets other jobs pass. `--class emulator` needs the lease of its `--device`.
  A leased emulator that runs outside of the queue takes 4 threads from it, within the same half.
- **Alive** is a job whose `.lock` is held. The kernel lets go of it with the process, also after SIGKILL.
- **The end:** when the command ends, what it left running ends too: SIGTERM, then a kill of its cgroup after
  2 seconds. When the runner is killed, a watchdog in the scope does that at once. The threads are free
  only when the scope is empty. Only the cgroup of the job with its own ID in its name is ever touched.
- **A place is kept** for 10 minutes for a waiting job that was killed or gave up with `--max-wait`. The same
  command in the same directory takes it again.
- **A job in a job** takes nothing from the queue and uses the threads of the outer one.
- **Leases and claims come first.** In a job, a `lease` or `gpu` command that would have to wait exits
  with 4 and writes no wait, because a job that waits keeps threads from the one it waits for.

**The ceiling.** On Linux with systemd, each job runs in a scope of its own with `CPUQuota` at its threads and
`TasksMax` at 1024 per thread, and with the memory and swap limits of the session that started it, as it is
no longer in the scope of that one. This needs no root, and the job cannot undo it. `AllowedCPUs` is not used:
systemd does not delegate `cpuset` to users. Instead, the job starts with the affinity of as many CPUs that no
other job has, so that tools which ask for the number of CPUs find the right one. Without systemd, only the
affinity is left, which a program can undo. Detached processes of a killed runner then end with the next sweep or job.
Without that, as on macOS, there is only the queue. stderr says so in both cases.

**The guard** is for work that never asks the queue. It is off until `cpu guard on` writes drop-ins for the
user's systemd, and `cpu guard off` removes them. They hold `app-t3code-agents-<server>.slice`, in which
T3 Code runs every agent session of any provider, and `kaiba-agents.slice` to the reserve. Jobs are in a slice
beside them, so with the guard all work of agents together stays within the threads of the host. Every guarded
slice has the whole reserve: with several T3 Code servers, or together with `kaiba-agents.slice`, it is more.

### 2.9 Process

`epic-gate start` runs a command that is no job of the queue, such as a dev server or a script that drives a
browser, and writes down what belongs to it. Everything in it ends when its command or its session does.
Only `epic-gate` writes to `procs/`, and it ends processes only while it holds `procs/.lock`.

```jsonc
// procs/<id>.json
{"v":1,"kind":"proc","id":"0123456789ab","state":"running","name":"bun dev","folder":"example-app",
 "owner":"child:43","epic_id":"example-app-42","pid":4711,"pid_start":123456,"pid_ns":"pid:[4026531836]","boot_id":"...",
 "session":{"pid":4200,"pid_start":120000,"pid_ns":"pid:[4026531836]"},"watcher":{"pid":4712,"pid_start":123460},
 "cgroup":"/user.slice/.../kaiba-proc-0123456789ab.scope","started_at":"...","expires_at":null,
 "ended_at":null,"reason":null,"processes":[],"forced":false}
```

| Field | Value |
| --- | --- |
| `kind` | `proc`, or `job` for a job of section 2.8 that was ended because its session is gone |
| `state` | `running`, or `ended` for one that had to be ended. That stays for 24 hours. A command that leaves nothing behind has no record any more |
| `name`, `folder`, `owner`, `epic_id` | As in a job. Without `--owner` and `--epic`, they come from the `TMPDIR` of `tmp init` |
| `pid`, `pid_start` | The command itself. `boot_id` and `pid_ns` say where the PIDs mean something |
| `session` | The process that it ends with. Null with `--no-session`: then only the end of its own command counts |
| `cgroup` | Its systemd scope, or null where systemd cannot be reached, in another PID namespace, and inside of a job, whose limits it must not leave |
| `reason` | `session`, `command` or `time` for what was over, `cleanup` for its node, `stopped` for `procs stop` |
| `processes`, `forced` | The names of what was ended, and whether it had to be killed |

- **The session** is found by itself: the command or job of `epic-gate` that it is started in, else the topmost
  `claude`, `codex`, `opencode` or `agy` above it, else the first process of the scope that it is started in.
  When in doubt, it is one that lives longer. `--session-pid` names another one.
- **A tree lives while its command and its session both live.** A command that puts itself in the background is
  over at once, so start a server in the foreground mode of its own.
- **What belongs to it** is its scope, which has its random ID in the name, and every process with its mark. The scope
  is not enough alone: Chromium asks systemd to move it to a scope of its own.
- **The mark** is the ID as a number in the soft limit of `RLIMIT_LOCKS` ("Max file locks" in `/proc/<pid>/limits`),
  which Linux has not used since 2.4. The kernel copies it to each child. Nothing else gets it: a service or an
  editor that only got the environment of the command does not belong to it. A job of the queue has its ID there, too.
- `KAIBA_PROC=<id>` in the environment is a hint, and no proof.
- **Only that is ever signalled.** The start time of a process is compared on a handle (`pidfd`) right before the
  signal, so a PID that was used again is never hit. Names, command lines and ages decide nothing.
- **Reported, and left alone,** is what nobody can prove: a process with its ID in the environment and no
  mark, one in the terminal session of a command without a scope that has no mark, a record from another PID namespace, and a record that cannot be read.
- **The end:** SIGTERM for all of it, and a kill of what is left after 5 seconds (`--grace`).
- **Who does it:** a watcher next to each command, which sleeps until the command or the session is gone. When that
  one was killed, too, `procs sweep` does it. Kaiba sweeps at its start and then every minute.
- **Jobs of the queue** have a `session` as well. A sweep stops the runner of one whose session is gone.
- **The log** has stdout and stderr of a command in the background. It is private to the user, and is deleted a day
  after its last line.

## 3. `epic-gate`

Every command prints exactly one JSON object on stdout, and nothing else there. Only `run` and
`start --foreground` leave stdout and the exit code to their command, and print the object just when they refuse it:

```jsonc
{"ok":true,"command":"pre-merge","checks":[{"name":"...","status":"pass|fail|skip","detail":"..."}],
 "errors":[],"data":{}}
```

| Exit | Meaning |
| --- | --- |
| 0 | Pass |
| 1 | Gate failed |
| 2 | Bad usage or schema |
| 3 | Lease held or capacity full, or a GPU claim has to wait. Try again later, at least every 5 minutes to keep the place in the line |
| 4 | Waiting would never end. Finish or release what the error names, then ask again. Never just wait |
| 5 | HEAD SHA mismatch |
| 6 | External dependency unavailable, or the memory of a GPU cannot be measured |

| Command | Contract |
| --- | --- |
| `event emit --epic E --kind K --actor A --summary S [--target --node --status --thread-url U --severity --patch JSON --data JSON --ts ISO --repo-dir P]` | `epic.started` creates the directory and the registry entry. `--status` is short for a patch of `nodes[--node].status`, and needs `--node`. So does `--thread-url`, which is short for `nodes[--node].thread`, see below. `--ts` forces the provenance `backfill`. `--repo-dir` only matters for `epic.started` and defaults to the current directory |
| `hazard emit --epic E --category C --severity S --summary T [--node N --actor A --evidence JSON --mitigation T]` | Opens a hazard: writes its line and `hazard.opened` |
| `hazard emit --epic E --resolve ID [--summary T --evidence JSON --mitigation T --actor A]` | Resolves it: writes the line and `hazard.resolved`. Everything not given is copied from the last line |
| `handoff write --epic E --issue N --input F` | Validates and rejects more than 2 PRs |
| `pre-council --repo-dir P --head SHA [--epic E --issue N]` | Clean tree, exact HEAD, not on the default branch, no U+2014 in added lines |
| `pre-merge --repo R --pr N --head SHA --owner O [--epic E --issue N] [--allow-zero-ci]` | Remote HEAD matches, all paginated checks are green, mergeable, evidence section present, live `repo-release` lease held by `O`. With `--epic`, also a council PASS on that SHA |
| `closeout --epic E` | All nodes terminal, no open PRs, a handoff for every `issue` node that is not `skipped`, no lease or GPU claim with this `epic_id`, not even a stale one, no open critical hazards, valid summary. A pass emits `epic.closed` |
| `lease acquire CLASS [--scope S --device D --need SIZE] --owner O [--epic E --ttl-min 30 --pid N]` | Atomic `mkdir`. The same holder re-acquiring renews the lease. `--device` is only for `emulators`, `--need` only for `heavy-tmp-db`, see below |
| `lease release CLASS [--scope S --device D] --owner O [--epic E]` | Releases the lease, or gives up a wait for it. Exits with 1 when this holder has neither |
| `lease list` | Lists every lease of the host with a valid `lease.json`, those of `emu-pool` too, and the live waits |
| `lease reap [--dry-run]` | Reaps the stale leases of every class. Verifies the expiry again just before removal. Also reaps expired GPU claims and waits |
| `gpu status` | Measures the GPUs and lists the live claims. Takes no lock and writes nothing |
| `gpu use --pool P --target N --owner O [--need SIZE --epic E --ttl-min 10]` | Claims a use of a workload, or renews that of the same holder |
| `gpu change --pool P --target N --owner O --reason R --note T [--epic E --ttl-min 10]` | Claims a change of a workload, or asks again |
| `gpu release --pool P --target N --owner O [--epic E]` | Releases the use and change claims of this holder on the workload, and gives up its waits for it. Exits with 1 when there are none |
| `run --class C [--threads N --min N --device D --owner O --epic E --label T --max-wait MINUTES] -- COMMAND` | Waits for threads, runs the command, and ends what it leaves behind. See section 2.8 |
| `cpu status` | Who runs and who waits, the capacity, the ceiling and the guard |
| `cpu set [--threads N --reserve N --browser-workers N]` | The threads of the host, how many of them jobs never get, and the limit for browser tests. `auto` goes back to the default |
| `cpu guard on`, `cpu guard off [--dry-run]` | The ceiling for work that skips the queue. Exits with 6 where systemd cannot hold it |
| `start [--foreground --owner O --epic E --label T --session-pid N --no-session --max-min MINUTES] -- COMMAND` | Runs the command in the background, and ends it with its session. With `--foreground`, this process becomes the command. See section 2.9 |
| `procs list` | What runs, what a sweep would end, what is unclear, and what was ended in the last day |
| `procs stop ID`, `procs stop --owner O [--epic E] [--grace SECONDS]` | Ends one process or job, or all of this owner |
| `procs sweep [--dry-run --grace SECONDS]` | Ends everything whose command or session is gone. With `--dry-run`, it only says so |
| `summary publish --epic E --input F [--assets-dir D]` | Validates, rejects path traversal, computes hashes, copies assets |
| `tmp init --epic E --issue N`, `tmp cleanup --epic E [--issue N] [--dry-run]` | Prints the path to export as `TMPDIR`. The cleanup first ends what still runs under the node, see below |
| `import-github --repo R --issue N` | Idempotent with deterministic IDs. Builds in a temp directory, then renames, then registers. Exits with 2 when the epic ID is registered to a directory outside `imported/`, so it never replaces a live epic |

| Command | `data` on success |
| --- | --- |
| `event emit` | `{id, seq}` |
| `hazard emit` | `{hazard_id, seq}` |
| `handoff write`, `summary publish` | `{path, seq}` |
| `pre-council`, `pre-merge` | `{head_sha}` |
| `closeout` | `{seq}` |
| `lease acquire` | `{lease, renewed}`, with `lease` as in `lease.json` and `renewed` true or false |
| `lease release` | `{lease}`, null when only a wait was given up |
| `lease list` | `{leases, waits}`. Each lease is a `WorldLease` of section 5, and each wait as in its file |
| `lease reap` | `{reaped, gpu_reaped, waits_reaped}`. `reaped` has `{class, scope, slot, owner, epic_id}` each, where `owner` and `epic_id` are null without a valid `lease.json`. `gpu_reaped` has `{file, type, pool, target, owner, epic_id}` each, all but `file` null without a valid claim. `waits_reaped` has the names of the files. With `--dry-run`, those it would reap |
| `gpu status` | `{gpus, claims}`. `gpus` is that of section 5 with `pids` in each workload, `claims` the live claims |
| `gpu use` | `{claim, renewed, change}`. `change` is the change claim that another holder is waiting with, or null |
| `gpu change` | `{claim, renewed}`. `renewed` is false when a pending claim becomes held |
| `gpu release` | `{released}`, the claims. Empty when only a wait was given up |
| `start` | `{id, pid, log, session_pid, tracked_by}`. `tracked_by` is `cgroup` or `mark` |
| `procs list` | `{running, orphans, reported, recent}`, see below |
| `procs stop` | `{ended, still_running}` |
| `procs sweep` | `{dry_run, running, ended, reported, recent}`. With `--dry-run`, `ended` is what it would end |
| `cpu status` | `{threads, reserve, capacity, services, browsers, used, outside, ceiling, guard, jobs}`. `outside` has the leased `emulators` that run outside of the queue and their `threads`, `ceiling` its `kind` and `problem`, `guard` its `files` and the `slices` with the ceiling that the kernel has now |
| `cpu set` | `{threads, reserve, capacity, services, browsers}`. `browsers` has the threads that browser tests can have together, or null |
| `cpu guard` | `{changed, slices}`, with the text of each file, or null for one that is removed |
| `tmp init` | `{path}`, see below |
| `tmp cleanup` | `{removed, kept, ended, still_running}`: paths, `{path, reason}` for each one it left, and what it ended and what not |
| `import-github` | `{epic_id, dir, seq}` |

- **`--thread-url`** is a URL with `://` and without spaces. It sets `thread.url`, and `thread.status` to
  `launched` unless `--patch` sets one. A `child.launched` whose patch names no thread URL passes, with a
  warning on stderr: nothing then links the node to its agent.
- **Events of the gates:** with `--epic`, `gate.passed` or `gate.failed`.
- **Events of the leases and GPU claims:** `lease.acquired`, `lease.released` and `lease.reaped` go to the
  epic in the `epic_id` of the lease or claim, whoever runs the command, also when `lease acquire` or a
  `gpu` command reaps. A change claim is acquired once it is `held`. A lease without an
  epic, or of an epic that is no longer registered, is handled the same but emits nothing. Neither do
  renewing and `--dry-run`.
- **Actors:** `lease.reaped` has `coordinator`. The others have `--owner` when that is an actor, and
  otherwise `coordinator`, which is also the default of every `--actor` that may be left out.
- **`--repo` and `--scope`** are converted to lowercase, because GitHub ignores case and `gh` does not.
- **Works without an epic:** without `--epic`, gates emit nothing and mark epic-only checks `skip`.
- **`--allow-zero-ci`** only passes when the API confirms that the repo has no applicable workflow.
- **`data.deadlock`** is there with every exit 4: `{cycle, release}` as in section 2.7, or null for who held
  something for too long while waiting.
- **`data.warnings`** of `lease acquire`, `gpu use` and `gpu change` is a list of texts, and only there when
  `--owner` and `--epic` do not go together: an actor without `--epic` is not unique on the host, and the
  waits of any other owner with `--epic` cannot be matched with those of `child:<key>`.
- **Leases** follow section 2.5. `lease acquire` and `lease release` of a class that starts with `gpu`
  exit with 2 and point to the `gpu` commands.
- **`--device`** is `emulator-<port>`. Acquiring renews the lease of this holder for that device, or names
  the one it has without a device, or else takes another slot. It exits with 3 when a live lease of another
  holder names the device, that of `emu-pool` too. Without `--device`, a holder with several emulator
  leases gets exit 2, for both commands.
- **`--need`** is a size as for `gpu use`, 2 GiB by default. More than the limit exits with 1, more than
  what is free with 3, and an unreadable file system with 6. The refusal has `need_bytes`, `used_bytes`,
  `reserved_bytes` and `limit_bytes` in `data`. A renewal keeps the size, and with a larger `--need` the
  difference has to fit, otherwise the lease stays as it was.
- **`run`** exits with the code of the command, and with 128 plus the number of the signal that ended it. 75
  means that `--max-wait` is over, and 126 or 127 that there is no such program. `{threads}` and `{workers}` in the
  command become the granted numbers. The job has them as `KAIBA_THREADS` and `KAIBA_WORKERS`, and also gets
  `GOMAXPROCS`, `RAYON_NUM_THREADS`, `OMP_NUM_THREADS`, `CMAKE_BUILD_PARALLEL_LEVEL` and `VITEST_MAX_WORKERS`.
  Node, Java, Go, Rust and `nproc` see the right number by themselves. Playwright and Bun do not.
- **`start`** exits with 1 when the command does not start, or when it cannot tell its session, and with 6 without
  the `/proc` of Linux. With `--foreground`, it exits like the command, and 126 or 127 mean the same as for `run`.
- **The lists of `procs`, `start` and `tmp cleanup`** have the fields of `WorldProcess` in section 5.
- **`procs stop` and `tmp cleanup`** never end the tree that they are called from.
- **One merge lock:** `repo-release` covers both merging and releasing.
- **`tmp init`** refuses paths over 80 characters, because longer ones can break Unix sockets.
  Chromium already fails above 62, because it puts a socket 45 characters below `TMPDIR`. Kaiba's
  Playwright config works around that with a short link. Use it so that a refusal stops the caller:
  `path="$(epic-gate tmp init --epic E --issue N | jq -er .data.path)" && export TMPDIR="$path"`.
- **`tmp cleanup`** requires a real path under the tmp root, a matching `.owner.json`, no symlinked
  parent, and no live process with its cwd or open files inside. Before that, it ends the processes and jobs of
  `child:<N>`, or with only `--epic` those of the whole epic. It leaves those of a session that still runs, and
  keeps their directory, unless the epic is over. With `--issue`, it also ends those of a finished node, and the
  session itself ends its own at any time. What they started through `epic-gate` ends with them.

### GPU claims

- `--pool` is the ID of a card, or a part of its name (any case) that only one card in `gpu status` has.
  Any other exits with 2 and lists those cards. The ID of a card that `gpu status` leaves out works too,
  and that in a live claim even when the card cannot be read.
- `--target` is the name of a workload as `gpu status` prints it.
- `SIZE` is an integer in bytes, or a number with `MiB` or `GiB`: `0`, `21474836480`, `20GiB`, `1.5GiB`.
- `--ttl-min` is 1 to 60.

`gpu use` checks in this order:

| Case | Exit |
| --- | --- |
| Renewal, and the workload is `gone` or `shrunk`. The claim stays as it is, and `data.changed` says which. Release it and claim again | 1 |
| New claim, and another holder has a change claim, `held`, or `pending` and not asked for later, on this card or on another card of the same program (section 2.6) | 3 |
| New claim, the workload is not loaded, and another holder's use claim has `need_bytes` above 0: it is being loaded. Without a measurement, it counts as loaded when such a claim has `measured_bytes` | 3 |
| New claim without `--need`, and a measured card has nothing with this name | 1 |
| The card is smaller than `--need` | 1 |
| More is reserved by `--need` than before, and the total, used or per-process memory is unknown | 6 |
| What `--need` reserves on top is more than total minus used minus everything reserved | 3 |
| New claim, and others asked before (section 2.7) | 3 |
| Renewal by an agent that waits for too long (section 2.7) | 4 |
| Otherwise written | 0 |

- A renewal otherwise works while a change is pending, so that a holder can finish its batch.
- A renewal without `--need` keeps `need_bytes`. `--need 0` says that everything is loaded. It is also
  how to claim a server whose processes cannot be read, such as one of another user.

`gpu change` checks in this order:

| Case | Exit |
| --- | --- |
| Another holder has a change claim, on this card or on another card of the same program, and the caller's own is not `held` yet | 3 |
| A measured card has nothing with this name, and nobody has a claim on it | 1 |
| Another holder has a live use claim, on this card or on another card of the same program, and the caller's own claim is not `held` yet. Written as `pending`, and asking again renews it | 3 |
| Not `held` yet, and others asked before (section 2.7). A claim that is `pending` already is renewed | 3 |
| Renewal of a `held` claim by an agent that waits for too long (section 2.7) | 4 |
| Otherwise written as `held` | 0 |

Each exit 3 in both tables becomes 4 when the request would close a circle. A change is then not written.

Each refusal in these tables has `data` with `holders` (the other use claims on the program: `owner`,
`epic_id`, `expires_at`), `change` (the change claim in the way, or the caller's own `pending` one, or null),
`free_bytes` (null when unknown) and `gpu`, the card as in `gpu status`. Nothing can force a claim.

## 4. Kaiba SQLite

Kaiba is the only writer. `epic-gate` writes files and never opens the database. It uses WAL,
`busy_timeout=5000` and `foreign_keys=ON`. The directory is `0700` and the file `0600`.

```sql
CREATE TABLE epics (
  epic_id TEXT PRIMARY KEY, repo TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL,
  provenance TEXT NOT NULL, started_at TEXT, updated_at TEXT NOT NULL, closed_at TEXT,
  last_seq INTEGER NOT NULL, state_json TEXT NOT NULL, source_dir TEXT NOT NULL);
CREATE TABLE epic_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE,
  seq INTEGER NOT NULL, ts TEXT NOT NULL, kind TEXT NOT NULL, event_json TEXT NOT NULL,
  UNIQUE (epic_id, seq));
CREATE TABLE epic_hazards (
  hazard_id TEXT PRIMARY KEY, epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE,
  status TEXT NOT NULL, severity TEXT NOT NULL, ts TEXT NOT NULL, hazard_json TEXT NOT NULL);
CREATE TABLE epic_handoffs (
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE, issue TEXT NOT NULL,
  handoff_json TEXT NOT NULL, PRIMARY KEY (epic_id, issue));
CREATE TABLE executive_summaries (
  epic_id TEXT PRIMARY KEY REFERENCES epics ON DELETE CASCADE,
  summary_json TEXT NOT NULL, published_at TEXT NOT NULL);
CREATE TABLE summary_assets (
  epic_id TEXT NOT NULL REFERENCES epics ON DELETE CASCADE, name TEXT NOT NULL,
  sha256 TEXT NOT NULL, mime TEXT NOT NULL, bytes INTEGER NOT NULL, PRIMARY KEY (epic_id, name));
CREATE TABLE ingest_cursors (
  path TEXT PRIMARY KEY, inode INTEGER NOT NULL, offset INTEGER NOT NULL, mtime_ms INTEGER NOT NULL);
```

**Ingest** polls the registry once a second and reads from the stored offset up to the last newline. If
a file is replaced or shrinks, that epic is re-ingested in one transaction. A missing source directory
never deletes history.

## 5. REST and SSE

Every route of the first table accepts only `GET` and `HEAD`. The few writes of Kaiba are in the second
one. Anything else returns 405.

| Route | Response |
| --- | --- |
| `/api/health` | `{ok, service:"kaiba", version, db}` |
| `/api/epics` | `{epics: EpicListItem[]}`, last updated first |
| `/api/epics/:id` | `{state, hazards, handoffs, has_summary, waits, wait_messages, waits_ready, truth, health}` |
| `/api/epics/:id/events?after=0&limit=1000` | `{events, last_seq, has_more}` |
| `/api/epics/:id/summary` | `ExecutiveSummary` or 404 |
| `/api/epics/:id/icon` | The logo of the repo from its checkout, as an image under the same rules, or 404 |
| `/api/epics/:id/nodes/:node/sessions` | The agent sessions of a node, see `sessions.ts`. The node `orchestrator` is the agent that runs the epic |
| `/api/epics/:id/assets/:name` | The image, with `nosniff` and a sandboxed CSP |
| `/api/sessions/:id/file?path=`, `/api/chat/file?path=` | An image or an HTML file that a chat names, or 404 for a missing and for a refused one. See `chat-files.ts` |
| `/api/previews/:id` | The HTML of a message for a sandboxed frame, for ten minutes |
| `/api/world` | `WorldSnapshot` |
| `/api/access` | `{can_write, via: "local" \| "tailnet", reason}`: whether the one who asks may write. It never names a login |
| `/api/autopilot` | `AutopilotView`, only for an operator |
| `/api/stream` | Server-sent events, see below |
| `/api/system`, `/api/system/stream` | The `@pelen/kit` system handlers |

| Write | Body | Response |
| --- | --- | --- |
| `POST /api/refresh` | None that means anything | `{ok: true, refreshed_at}`, after every source was read again. Callers share one that goes on or ended less than 5 seconds ago. Everybody who can read may call it |
| `POST /api/previews` | `{html}` | 201 with `{url}`, the address of its preview. Everybody who can read may call it |
| `PUT /api/autopilot/settings` | The settings to change, one or all of `AutopilotSettings` | `AutopilotView`, or 400. `enabled: true` also ends a pause of its own |
| `POST /api/ai/messages/:id/confirm`, `/dismiss` | `{}` | `MessageView`. A message that the chat has prepared goes to its agent, or not. 404, 409 or 429 say why it stays |

The other writes are in `kaiba/src/shared/`: the chat and its runs in `ai.ts`, messages to sessions in
`sessions.ts`, and the message to a stuck agent in `waits.ts`. Every write needs:

- an `Origin` that is the host of the request, else 403.
- over a proxy such as Tailscale Serve, a login in `KAIBA_OPERATORS`, else 403, except for the refresh and the previews. Reading `/api/autopilot` and
  everything below `/api/ai` and `/api/chat` needs that as well, and answers 401 without any login.
- its own type of body, `application/json` in this table, else 415. The refresh takes any.
- a declared length within its limit, 64 KiB in this table, else 411 or 413.

- An error is `{error: string}` with status 400 (bad parameter), 404 or 405.
- `db` is `"ok"` or `"error"`. With `"error"`, `ok` is false and the status is 503.
- `hazards` holds the latest line of each hazard, in the order they were opened.
- `events` holds events with `seq > after` in order. `limit` is 1 to 1000. `last_seq` is the last `seq`
  of the whole epic, not of the page.

```ts
interface EpicListItem {
  epic_id: string; repo: string; title: string;
  status: EpicStatus; phase: string; provenance: Provenance;
  started_at: string | null; updated_at: string; closed_at: string | null;
  last_seq: number;
  // `status`, `closed_at`, `nodes` and `prs` are the observed ones, as in EpicTruth.
  nodes: Record<NodeStatus, number>;                     // every status is present
  prs: { open: number; merged: number; closed: number }; // nodes by the state of their latest PR
  open_hazards: number;
  has_summary: boolean;
  waits: { warning: number; stuck: number; quiet_since: string | null };
  health: EpicHealth;
  orchestrator_url: string | null; // epic.orchestrator_url, else the coordinator that was found
  icon_url: string | null;         // null without a logo in the checkout
}

// Whether an epic goes on. Phases and skipped nodes are in none of the numbers.
interface EpicHealth {
  state: "planned" | "running" | "needs_you" | "blocked" | "done" | "failed";
  done: number; total: number; running: number;
  blockers: {                      // the oldest first
    id: string;                    // the same for as long as it lasts
    node: string | null;           // null for the coordinator
    kind: "question" | "limit" | "released" | "blocked" | "failed" | "quiet";
    since: string; summary: string;
  }[];
}

// What is observed, beside what `state` says. Every node of the epic is in `nodes`.
interface EpicTruth {
  epic: { status: EpicStatus; closed_at: string | null }; // closed as soon as its issue is
  nodes: Record<string, {
    status: NodeStatus;            // the observed one
    reason: "event" | "thread" | "pr" | "issue"; // what it comes from
    thread: NodeThread | null;
    pr: { number: number; url: string; state: PrState; checks: CiState; synced_at: string } | null;
  }>;
  coordinator: NodeThread | null;
  read_at: string | null;          // of the source with the oldest answer, or null without any
  unread: string[];                // sources that gave no answer the last time
}

interface NodeThread {
  host: "antigravity" | "claudeAgent" | "codex" | "opencode" | "t3code";
  url: string; title: string | null;
  role: string | null;             // from a title such as "scout: the login page"
  state: "running" | "asking" | "idle" | "failed" | "limited";
  since: string; updated_at: string;
  question: {                      // only while asking
    id: string; asked_at: string;
    questions: { header: string; question: string;
                 options: { label: string; description: string }[]; multi: boolean }[];
  } | null;
  reset_at: string | null;         // only while limited, when the host says it
  linked_by: "event" | "handoff" | "record" | "pr" | "branch";
}

interface AutopilotView {
  settings: {
    enabled: boolean; dry_run: boolean;
    limit_minutes: number;         // 10 to 1440
    decide: boolean;
    fallbacks: { provider: string; model: string }[];
    paused_epics: string[];
  };
  paused_reason: string | null;    // it has stopped itself, and `enabled` is false
  actions: {                       // the latest first
    id: string; epic_id: string; node: string | null; blocker_id: string; step: number;
    kind: "message" | "answer" | "resume" | "switch_model" | "alert";
    target: string;                // the URL of a thread, `<provider>:<session>` or `user`
    text: string; reason: string;
    status: "claimed" | "sent" | "failed" | "dry_run";
    error: string | null; created_at: string;
  }[];
}

interface WorldLease {
  class: string; scope: string | null; slot: number; owner: string; epic_id: string | null;
  acquired_at: string; expires_at: string; stale: boolean; source: "agent-world" | "emu-pool";
  device: string | null; need_bytes: number | null;
}

interface WorldGpu {
  id: string; name: string;
  total_bytes: number | null; used_bytes: number | null; reserved_bytes: number;
  measured: boolean;               // false when the memory of single programs is unknown
  workloads: {
    name: string;
    bytes: number | null;          // null when not measured, 0 when not loaded
    reserved_bytes: number;
    activity: "active" | "idle" | null; // null when unknown or not loaded
    uses: { owner: string; epic_id: string | null; changed: "gone" | "shrunk" | null }[];
    change: { owner: string; epic_id: string | null; state: "pending" | "held";
              reason: "no-room" | "reconfigure" | "wedged"; note: string } | null;
  }[];
}

type WaitResource =
  | { kind: "lease"; class: string; scope: string | null; device: string | null; need_bytes: number | null }
  | { kind: "gpu"; type: "use" | "change"; pool: string; target: string; need_bytes: number | null };

interface WorldWait {
  id: string;                      // the file name without .json
  owner: string; epic_id: string | null;
  resource: WaitResource;
  reason: "device" | "full" | "space" | "change" | "loading" | "no-room" | "in-use" | "turn";
  blocked_by: { owner: string; epic_id: string | null }[];
  deadlock: {
    cycle: { owner: string; epic_id: string | null; resource: WaitResource }[];
    release: WaitResource[];       // what the first agent of the cycle has to release
  } | null;
  since: string; asked_at: string; expires_at: string;
}

interface WorldSnapshot {
  ts: string;
  leases: WorldLease[];
  waits: WorldWait[];
  capacity: { class: string; used: number; total: number }[]; // "repo-release:example/app" with a scope
  gpus: WorldGpu[] | null;
  tmp: { total_bytes: number; used_bytes: number; used_percent: number;
         limit_bytes: number; reserved_bytes: number } | null;
  postgres: "accepting" | "rejecting" | "no-response" | "unknown";
  quota: { pool: string; provider: string; exhausted_at: string | null; retry_after: string | null;
           note: string; state: "available" | "exhausted" | "recovered";
           usage?: { used_percent: number; window_minutes: number; resets_at: string }[] }[];
  observed: { class: "emulators"; devices: {
    name: string; serial: string | null; started_at: string | null;
    holder: { owner: string; epic_id: string | null; source: "agent-world" | "emu-pool" } | null;
    unheld: "no-lease" | "expired" | "holder-gone" | "unclear" | null;
  }[] | null }[];
  agents: { provider: "antigravity" | "claudeAgent" | "codex" | "opencode";
            running: number | null }[];
  cpu?: { threads: number; capacity: number; used: number; outside: number;
          jobs: { id: string; state: "running" | "waiting"; class: "unit" | "e2e" | "build" | "emulator";
                  name: string; folder: string; owner: string | null; epic_id: string | null;
                  device: string | null; threads: number | null; want: number; least: number;
                  ceiling: "cgroup" | "affinity" | "none" | null;
                  since: string; started_at: string | null }[] };
  processes?: { dry_run: boolean; running: WorldProcess[]; orphans: WorldProcess[];
                ended: WorldProcess[]; reported: WorldProcess[] };
}
interface WorldProcess {
  id: string; kind: "proc" | "job"; name: string; folder: string; owner: string | null; epic_id: string | null;
  pid: number | null; started_at: string | null; ended_at: string | null;
  reason: "session" | "command" | "time" | "cleanup" | "stopped" | null;
  processes: string[]; forced: boolean; problem: string | null;
}
```

- **`truth` and `health`** are worked out by the server when they are asked for. They are never written to the
  event log or its state, and a replay never uses them. Without a source that is on, both say what the
  event log says. `KAIBA_T3_SESSIONS` (`0`, `1`, or `auto` for when T3 Code has a database here) and
  `KAIBA_GITHUB` (`0` or `1`) turn the sources on. Unset means off. The deployed unit sets `auto` and `1`.
- `leases` and `used` follow section 2.5. `capacity` holds every class without a scope, and each class
  with one for every scope that has a lease. GPUs and `heavy-tmp-db` have no capacity.
- `waits` holds the valid files in `waits/` that have not expired, oldest `since` first. Kaiba reads them like
  claims and never writes there. A file says who was in the way when the agent last asked, so Kaiba looks at
  who still is:
  - **`blocked_by` of a lease** is every holder of a live lease of that class and scope, also of `emu-pool`.
    When the named `device` is leased, it is only the holder of that one, and with the reason `device` it is
    nobody once that lease is over. With `space` the agent itself does not count, and an empty list in the
    file stays empty.
  - **`blocked_by` for a GPU** is who is in the file and still has a live claim: with `no-room` on the card,
    with `change` a change claim on the program, and else any claim on the program, on any card.
  - **With the reason `turn`** it is who is in the file and still waits for the same class and scope, or for
    the same card or program.
  - **`deadlock`** is that of the file while its `state` is `deadlock` and the circle is still closed: each
    agent in `cycle` still waits for its `resource`, and the next one, or the first after the last, still
    holds that. Otherwise it is null.
  - A `pending` change claim counts as a wait in these two rules, also without a file, but is not in `waits`.
- `gpus` follows section 2.6. It is null when neither the DRM directory nor `nvidia-smi` can be read, and
  `[]` when there is no card. Cards sort by ID, and `uses` by owner, then epic. `reserved_bytes` of a card
  is the sum over its workloads. A live claim on a card that is not listed adds the card with the name
  `GPU <id>`, null values and `measured: false`.
- Kaiba may measure less often than it reads claims, but it never answers with a measurement that is 30
  seconds old or older. A claim that was made or renewed after the measurement is never `changed`.
- `activity` is `active` when a process of the workload used the card in the last 60 seconds, and `idle` when
  none did. Only Kaiba reports it, because it needs more than one measurement. A process is busy from 10% on:
  on NVIDIA by the larger of `sm`, `enc` and `dec` of `nvidia-smi pmon -c 1 -s u`, elsewhere by how much the
  `drm-engine-<name>` times in `fdinfo` grew since the last measurement. Loaded and idle without a claim is
  normal. Active without a claim is not, and Kaiba warns about it.
- Work under a claim says nothing about work without one. So a workload without a use claim and without a
  held change is `idle` when it had one while it last worked, until it works again without one. The work that
  one measurement finds can be from before, so a claim at the measurement before it counts, too.
- `observed` reports the emulators that run on the host, at most 20, sorted by name and serial. `devices` is
  `null` when the probe is unavailable and `[]` when nothing is running. `name` is the AVD, with 1 to 100
  characters. `serial` and `started_at` are null when unknown.
- `holder` is that of the live lease that names the serial. `unheld` is null exactly when there is one, and
  otherwise says why there is none:

  | `unheld` | Meaning |
  | --- | --- |
  | `expired` | A lease names it, but has expired. One that ended before the emulator started does not count |
  | `holder-gone` | As before, but the lease is stale because its process is gone |
  | `unclear` | A live lease could be the one, but it names no device, or the serial of this emulator is unknown |
  | `no-lease` | No lease names it: started outside the gate, or left running after its lease was released or reaped |
- `tmp` is the temp file system of section 2.5, with its limit and what is reserved there.
- `quota` holds every pool of the `<host-root>/PROVIDERS.md` of every host (the rows of `## Quota pools`,
  and `<provider>/<model>` for a rung that no row matches) and of every
  `<host-root>/state/quota-ledger.tsv`, sorted by name. The ledger can be a symlink to a file with the
  same name. When a pool is in several ledgers, the latest `retry_after` wins. An entry is `recovered`
  from `retry_after` on. One hour later it no longer counts, so a configured pool is `available` and any
  other pool is left out. A pool that is `available` has no times and an empty `note`.
- `usage` holds the limits that the provider last reported, for windows that have not reset since. It is
  left out when nothing is reported. Only Codex reports limits: they are the `rate_limits` of its recent
  rollouts, read at most once per minute.
- `agents` counts the agent processes on the host by process name, in that order. An agent and its direct
  child processes of the same name count once. `running` is `null` when the processes cannot be read.
- `cpu` is the queue of section 2.8: the jobs that run, longest first, and then those that wait, in the order
  of the line. `used` is what the jobs have, and `outside` what leased emulators outside of the queue take
  from it. A job whose `epic-gate run` is gone is left out, by its PID and start time. `cpu` is left out
  while no job was ever started with this version.
- Unavailable readings are `null` or `unknown`, never zero.
- `processes` is what the last sweep of section 2.9 found. `ended` are those of the last 24 hours, whoever ended
  them, the last one first. `reported` has the reason in `problem`. Kaiba sweeps every `KAIBA_SWEEP_SECONDS`
  (60). With `KAIBA_SWEEP=dry-run` these sweeps end nothing, and `orphans` has what they would end. The
  watchers still do their work. The turns and runs that
  Kaiba starts are processes of section 2.9, too: a turn ends with Kaiba, and a run of the chat goes on without
  it. `processes` is left out before the first sweep, where `epic-gate` cannot follow processes, and when Kaiba
  has another `agent-world` than `epic-gate`.

### Stream

| Event | `id` | Data |
| --- | --- | --- |
| `epic.event` | `epic_events.id` | The event of section 2.1 |
| `epic.changed` | none | `{epic_id, last_seq}`. Sent when a hazard, handoff or summary changed, or the epic was re-ingested |
| `waits.changed` | none | `{epic_id}`. Sent when the waits, the truth or the health of an epic changed, which needs no event |
| `world` | none | `WorldSnapshot`. Sent on connect and whenever it changes, but not for `asked_at` and `expires_at` of a wait alone |

- With `Last-Event-ID`, the server first sends every row after that ID. Without it, the stream starts
  at the current end.
- The server sends a comment line at least every 15 seconds. A client that hears nothing for 45
  seconds reconnects.
- A client loads over REST each time the stream opens, including reconnects. After a re-ingest it may
  see an event twice, so it identifies events by `(epic_id, seq)`.

Client routes are `/`, `/world`, `/settings`, `/chat`, `/chat/:id/:node` and
`/epics/:id/{canvas,sequence,summary}`.

## 6. Executive summary

`summary/executive-summary.json`:

```jsonc
{"v":1,"epic_id":"...","title":"...","status":"shipped|partial|aborted","provenance":"live",
 "pitch":"...","repos":["example/app"],"safety_tag":null,"final_sha":null,"closed_at":null,
 "kpis":[{"label":"...","value":"4","unit":null,"tone":"neutral|good|warn|bad"}],
 "deltas":[{"metric":"...","before":412,"after":187,"unit":"s","better":"lower|higher|neutral"}],
 "merged_prs":[{"issue":"43","repo":"example/app","number":51,"url":"...","title":"...",
                "merge_sha":"<40 hex>","council_rounds":1,"ci":"passed","backlog":[]}],
 "breakthroughs":[{"title":"...","body":"..."}],
 "health":[{"service":"...","url":null,"status":"ok|down|unknown","checked_at":null}],
 "showcase":[{"asset":"dashboard-light.svg","caption":"...","alt":"...","theme":"light|dark|any"}],
 "assets":[{"name":"dashboard-light.svg","sha256":"<64 hex>","mime":"image/svg+xml","bytes":1024,
            "width":640,"height":360}],
 "owner_notes":["..."]}
```

- `kpis[].value` is a string or a number. `deltas[].before` and `after` are numbers.
- These may be null: `safety_tag`, `final_sha`, `closed_at`, `kpis[].unit`, `deltas[].unit`,
  `merged_prs[].issue`, `merge_sha` and `council_rounds`, `health[].url` and `checked_at`,
  `assets[].width` and `height`.
- `closed_at` is null in a summary that was published before the epic closed. The state has the time.
- `merged_prs[].ci` is a `ci.state` of section 2.2.
- `mime` is `image/png`, `image/jpeg`, `image/webp` or `image/svg+xml`, and matches the extension.
- The names in `assets` are unique, and every `showcase[].asset` is one of them.
- Imported summaries contain only values found on GitHub. A section without data is an empty array,
  and the UI says "Not recorded".

## Fixtures

Everything here is synthetic. Never add data from a real repo, person or host.

| File | Content |
| --- | --- |
| `fixtures/example-app-42/` | A complete, closed epic in the layout of section 1. It contains every event kind |
| `fixtures/example-app-42/state.json` | The expected result of `fold(events.jsonl)` |
| `fixtures/agent-world/`, `fixtures/emu-pool/` | Lease, GPU claim and wait files in the layout of sections 1, 2.5, 2.6 and 2.7. One wait is expired, and one closes a circle |
| `fixtures/gpu-host/` | A host with three cards for section 2.6: `proc/`, `drm/`, and an `nvidia-smi` that prints `gpus.csv`, `apps.csv` and `pmon.txt` |
| `fixtures/world.json` | The `WorldSnapshot` at its `ts`, with exactly those leases, claims and cards. `activity` is that of a second measurement |
| `fixtures/merge-patch.json` | The test cases of RFC 7386, Appendix A, and a few more |

An implementation of the fold passes when it reproduces every `result` in `merge-patch.json` and the
golden `state.json`.
