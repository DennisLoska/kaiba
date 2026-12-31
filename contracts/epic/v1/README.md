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
  leases/<class>[__<encoded scope>]__<slot>.lock/lease.json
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
| `lease.*` | `class`, `scope`, `slot`, `owner` |
| `hazard.*` | `hazard_id` |
| `handoff.written` | `status` |

### 2.2 State

```jsonc
{"v":1,"epic_id":"...","seq":17,"updated_at":"...",
 "epic":{"title","repo","issue","url","status","phase","risk_tier?","default_branch?",
         "safety_tag?","final_sha?","started_at?","closed_at?","provenance","charter?":{},"baselines?":{}},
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
| `heavy-tmp-db` | null | 2 |
| `gpu-lmstudio` | null | 1 |
| `gpu-nvidia` | null | 1 |
| `repo-release` | a repo, required | 1 per repo |
| `repo-migration` | a repo, required | 1 per repo |

- There are no other classes. `<class>:<scope>` is the short form for text and for `capacity`.
- `slot` counts from 0 to the capacity minus 1.
- The directory name has the scope percent-encoded, as by `urllib.parse.quote(scope, safe="")`:
  `repo-release__example%2Fapp__0.lock`. Readers take every value from `lease.json`. The name only
  counts when there is no valid one, see below.
- `AGENT_WORLD_CAP_<CLASS>` overrides a capacity with an integer from 1. The class is in uppercase with
  `_` for `-`: `AGENT_WORLD_CAP_HEAVY_TMP_DB`. For a class with a scope it applies to each scope.
- A lease is stale from `expires_at` on. `pid` is only a hint and never makes a lease stale: agents call
  the CLI from short-lived shells.
- A stale lease keeps its slot and counts as used until it is reaped. When no slot is free,
  `lease acquire` first reaps the stale leases of its own class and scope.
- A process may die between the `mkdir` and the `lease.json`. A directory without a valid `lease.json`
  counts as used by the class and scope in its name, and is reaped like a stale lease once its mtime is
  60 seconds old. Kaiba counts it in `capacity` and leaves it out of `leases`.
- `owner` is any string of 1 to 100 characters, usually an actor of section 2.1.
- **The holder is `owner` and `epic_id` together.** Leases are shared by the whole host, and every epic
  has a `coordinator`. Renewing, releasing and the lease check of `pre-merge` compare both, and without
  `--epic` the `epic_id` is null. An owner without an epic must be unique on the host, such as a thread
  ID.

**`emu-pool`** is a separate tool for Android emulators. Nothing here ever writes to its directory.
`AGENT_WORLD_EMU_POOL_DIR` names it. When that is unset or missing, there are no `emu-pool` leases. Each
of its leases is a `leases/slot-<n>.lock/lease.json` with `slot`, `worktree`, `holderPid`, `acquiredAt`,
`lastHeartbeatAt` and `ttlMs`, and becomes a lease of the class `emulators`:

| Field | Value |
| --- | --- |
| `slot` | `slot`, which counts from 1 there |
| `owner` | The last path segment of `worktree`, or `emu-pool` without one |
| `scope`, `epic_id` | null |
| `acquired_at` | `acquiredAt` |
| `expires_at` | `lastHeartbeatAt` (or `acquiredAt`) plus `ttlMs` (or 30 minutes) |
| `stale` | Expired, or `holderPid` is set and that process is gone |

Live `emu-pool` leases count as used `emulators`. Stale ones do not, because that pool reaps them itself.

## 3. `epic-gate`

Every command prints exactly one JSON object on stdout, and nothing else there:

```jsonc
{"ok":true,"command":"pre-merge","checks":[{"name":"...","status":"pass|fail|skip","detail":"..."}],
 "errors":[],"data":{}}
```

| Exit | Meaning |
| --- | --- |
| 0 | Pass |
| 1 | Gate failed |
| 2 | Bad usage or schema |
| 3 | Lease held or capacity full |
| 5 | HEAD SHA mismatch |
| 6 | External dependency unavailable |

| Command | Contract |
| --- | --- |
| `event emit --epic E --kind K --actor A --summary S [--target --node --status --severity --patch JSON --data JSON --ts ISO --repo-dir P]` | `epic.started` creates the directory and the registry entry. `--status` is short for a patch of `nodes[--node].status`, and needs `--node`. `--ts` forces the provenance `backfill`. `--repo-dir` only matters for `epic.started` and defaults to the current directory |
| `hazard emit --epic E --category C --severity S --summary T [--node N --actor A --evidence JSON --mitigation T]` | Opens a hazard: writes its line and `hazard.opened` |
| `hazard emit --epic E --resolve ID [--summary T --evidence JSON --mitigation T --actor A]` | Resolves it: writes the line and `hazard.resolved`. Everything not given is copied from the last line |
| `handoff write --epic E --issue N --input F` | Validates and rejects more than 2 PRs |
| `pre-council --repo-dir P --head SHA [--epic E --issue N]` | Clean tree, exact HEAD, not on the default branch, no U+2014 in added lines |
| `pre-merge --repo R --pr N --head SHA --owner O [--epic E --issue N] [--allow-zero-ci]` | Remote HEAD matches, all paginated checks are green, mergeable, evidence section present, live `repo-release` lease held by `O`. With `--epic`, also a council PASS on that SHA |
| `closeout --epic E` | All nodes terminal, no open PRs, a handoff for every `issue` node that is not `skipped`, no lease with this `epic_id`, not even a stale one, no open critical hazards, valid summary. A pass emits `epic.closed` |
| `lease acquire CLASS [--scope S] --owner O [--epic E --ttl-min 30 --pid N]` | Atomic `mkdir`. The same holder re-acquiring renews the lease |
| `lease release CLASS [--scope S] --owner O [--epic E]` | Exits with 1 when this holder has no such lease |
| `lease list` | Lists every lease of the host with a valid `lease.json`, those of `emu-pool` too |
| `lease reap [--dry-run]` | Reaps the stale leases of every class. Verifies the expiry again just before removal |
| `summary publish --epic E --input F [--assets-dir D]` | Validates, rejects path traversal, computes hashes, copies assets |
| `tmp init --epic E --issue N`, `tmp cleanup --epic E [--issue N] [--dry-run]` | Prints the path to export as `TMPDIR` |
| `import-github --repo R --issue N` | Idempotent with deterministic IDs. Builds in a temp directory, then renames, then registers. Exits with 2 when the epic ID is registered to a directory outside `imported/`, so it never replaces a live epic |

| Command | `data` on success |
| --- | --- |
| `event emit` | `{id, seq}` |
| `hazard emit` | `{hazard_id, seq}` |
| `handoff write`, `summary publish` | `{path, seq}` |
| `pre-council`, `pre-merge` | `{head_sha}` |
| `closeout` | `{seq}` |
| `lease acquire` | `{lease, renewed}`, with `lease` as in `lease.json` and `renewed` true or false |
| `lease release` | `{lease}` |
| `lease list` | `{leases}`, each a `WorldLease` of section 5 |
| `lease reap` | `{reaped}`, each `{class, scope, slot, owner, epic_id}`. `owner` and `epic_id` are null without a valid `lease.json`. With `--dry-run`, those it would reap |
| `tmp init` | `{path}`, see below |
| `tmp cleanup` | `{removed, kept}`: paths, and `{path, reason}` for each one it left |
| `import-github` | `{epic_id, dir, seq}` |

- **Events of the gates:** with `--epic`, `gate.passed` or `gate.failed`.
- **Events of the leases:** `lease.acquired`, `lease.released` and `lease.reaped` go to the epic in the
  `epic_id` of the lease, whoever runs the command, also when `lease acquire` reaps. A lease without an
  epic, or of an epic that is no longer registered, is handled the same but emits nothing. Neither do
  renewing and `--dry-run`.
- **Actors:** `lease.reaped` has `coordinator`. The others have `--owner` when that is an actor, and
  otherwise `coordinator`, which is also the default of every `--actor` that may be left out.
- **`--repo` and `--scope`** are converted to lowercase, because GitHub ignores case and `gh` does not.
- **Works without an epic:** without `--epic`, gates emit nothing and mark epic-only checks `skip`.
- **`--allow-zero-ci`** only passes when the API confirms that the repo has no applicable workflow.
- **Leases** follow section 2.5.
- **One merge lock:** `repo-release` covers both merging and releasing.
- **`tmp init`** refuses paths over 80 characters, because longer ones can break Unix sockets.
  Chromium already fails above 62, because it puts a socket 45 characters below `TMPDIR`. Kaiba's
  Playwright config works around that with a short link. Use it so that a refusal stops the caller:
  `path="$(epic-gate tmp init --epic E --issue N | jq -er .data.path)" && export TMPDIR="$path"`.
- **`tmp cleanup`** requires a real path under the tmp root, a matching `.owner.json`, no symlinked
  parent, and no live process with its cwd or open files inside.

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

Every route accepts only `GET` and `HEAD`. Anything else returns 405.

| Route | Response |
| --- | --- |
| `/api/health` | `{ok, service:"kaiba", version, db}` |
| `/api/epics` | `{epics: EpicListItem[]}`, last updated first |
| `/api/epics/:id` | `{state, hazards, handoffs, has_summary}` |
| `/api/epics/:id/events?after=0&limit=1000` | `{events, last_seq, has_more}` |
| `/api/epics/:id/summary` | `ExecutiveSummary` or 404 |
| `/api/epics/:id/assets/:name` | The image, with `nosniff` and a sandboxed CSP |
| `/api/world` | `WorldSnapshot` |
| `/api/stream` | Server-sent events, see below |
| `/api/system`, `/api/system/stream` | The `@pelen/kit` system handlers |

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
  nodes: Record<NodeStatus, number>;                     // every status is present
  prs: { open: number; merged: number; closed: number }; // nodes by pr.state
  open_hazards: number;
  has_summary: boolean;
}

interface WorldLease {
  class: string; scope: string | null; slot: number; owner: string; epic_id: string | null;
  acquired_at: string; expires_at: string; stale: boolean; source: "agent-world" | "emu-pool";
}

interface WorldSnapshot {
  ts: string;
  leases: WorldLease[];
  capacity: { class: string; used: number; total: number }[]; // "repo-release:example/app" with a scope
  tmp: { total_bytes: number; used_bytes: number; used_percent: number } | null;
  postgres: "accepting" | "rejecting" | "no-response" | "unknown";
  quota: { pool: string; provider: string; exhausted_at: string | null; retry_after: string | null;
           note: string; state: "available" | "exhausted" | "recovered";
           usage?: { used_percent: number; window_minutes: number; resets_at: string }[] }[];
  observed: { class: "emulators" | "gpu-lmstudio" | "gpu-nvidia"; device: string | null;
              names: string[] | null }[];
  agents: { provider: "antigravity" | "claudeAgent" | "codex" | "opencode";
            running: number | null }[];
}
```

- `leases` and `used` follow section 2.5. `capacity` holds every class without a scope, and each class
  with one for every scope that has a lease.
- `observed` reports live host usage for `emulators`, `gpu-lmstudio` and `gpu-nvidia`, in that order,
  independently of leases. `device` is the graphics card name (1 to 100 characters), or `null` for
  `emulators` and whenever the hardware name is unknown. In `names`, `null` means the probe is
  unavailable, `[]` means nothing is running, and non-empty arrays hold sorted, deduplicated names
  (1 to 100 characters each, at most 20).
- `tmp` is the file system of `/tmp`.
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
- Unavailable readings are `null` or `unknown`, never zero.

### Stream

| Event | `id` | Data |
| --- | --- | --- |
| `epic.event` | `epic_events.id` | The event of section 2.1 |
| `epic.changed` | none | `{epic_id, last_seq}`. Sent when a hazard, handoff or summary changed, or the epic was re-ingested |
| `world` | none | `WorldSnapshot`. Sent on connect and whenever it changes |

- With `Last-Event-ID`, the server first sends every row after that ID. Without it, the stream starts
  at the current end.
- The server sends a comment line at least every 15 seconds. A client that hears nothing for 45
  seconds reconnects.
- A client loads over REST each time the stream opens, including reconnects. After a re-ingest it may
  see an event twice, so it identifies events by `(epic_id, seq)`.

Client routes are `/` and `/epics/:id/{canvas,sequence,summary}`.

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
| `fixtures/agent-world/`, `fixtures/emu-pool/` | Lease files in the layout of sections 1 and 2.5 |
| `fixtures/world.json` | The `WorldSnapshot` at its `ts`, with exactly those leases |
| `fixtures/merge-patch.json` | The test cases of RFC 7386, Appendix A, and a few more |

An implementation of the fold passes when it reproduces every `result` in `merge-patch.json` and the
golden `state.json`.
