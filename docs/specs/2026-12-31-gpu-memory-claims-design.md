# GPU Memory Claims Design

**Status:** auto-approve: true ("oneshot, auto-approve: true", "Full auto: do not pause for approvals")
**Date:** 2026-12-31
**Risk tier:** T2 (standard)

## Problem

#131 gave each graphics card one exclusive lease. That is the wrong unit. Two agents can send requests to the same loaded model at once without harm, but they block each other. What does harm is one agent unloading, reloading or restarting something that another agent is using. The two classes also named one app and one vendor, which is no use to anybody else.

## Decision

A claim is on a **share of a card's memory held by a workload**, which is any process, not on the card. The memory is measured per process, never guessed. There are two kinds:

| Claim | For | How many |
| --- | --- | --- |
| `use` | Working with what is loaded, or loading it | Any number per workload |
| `change` | Unloading, reloading, freeing memory, restarting | One per workload, and only when nobody else uses it |

State is files written only by `epic-gate`. Kaiba reads and shows them. Claims coordinate agents that cooperate. **They are not a security boundary:** a program that never asks is not stopped, only noticed.

### Alternatives considered

- **Exclusive lease per card (today):** blocks harmless sharing.
- **Claims on models:** needs an adapter for every server. A process that loads several models itself could not be described. Rejected: the workload is the process.
- **Kaiba calls `epic-gate gpu status`:** one measurement instead of two, but the server would depend on an installed Python script. Rejected: the epic contract already has two implementations held together by golden fixtures, and this follows that pattern.

## Refinements of the draft spec, with reasons

1. **Holders may renew while a change is pending.** The draft refused renewals. With a 10 minute TTL, that would end a holder's claim in the middle of a long batch and then grant the change that unloads its model, which is the accident this feature exists to prevent. Renewal succeeds and tells the holder that a change is waiting. New holders are refused, so the workload still drains.
2. **Integrated or discrete is not decided by comparing memory sizes alone.** A discrete 8 GB card in a host with 64 GB of RAM also reports more GTT than VRAM. Counting that GTT would admit loads that do not fit. A card is unified only when its GTT is larger *and* the driver offers neither `mem_busy_percent` nor `pcie_bw`, which amdgpu only has for discrete cards.
3. **The home directory is never a name.** Desktop programs run with the home directory as their working directory, so the draft's rule would name them after the user.
4. **One loader at a time.** While one owner has reserved memory for a workload that is not loaded yet, another owner is told to wait. Otherwise both would load it.
5. **Reservations count once per workload,** not once per claim, because two users of one model load it once.
6. **Failures that waiting cannot fix do not exit with 3.** Exit 3 means "try again later".
7. **The baseline for detection grows.** It is the largest measurement at claim time or at a renewal, so memory that was loaded after the claim is protected too.

## Assumptions

- The gate keeps finding its state through `XDG_STATE_HOME`, as today.
- `gpu-lmstudio` leases exist on hosts that ran #131. They expire within their TTL and are then reaped.
- No new dependencies, no hooks, no automatic unloading, no T3 messaging code.

## 1. Measurement

Implemented twice with the same rules: `bin/epic-gate` (Python, standard library) and `kaiba/server/gpu.ts`. `contracts/epic/v1/fixtures/gpu-host/` is a small synthetic host that both must read the same way.

**Inputs.** Real paths are `/proc`, `/sys/class/drm` and `nvidia-smi` from `PATH`. The gate takes `AGENT_WORLD_PROC_DIR`, `AGENT_WORLD_DRM_DIR` and `AGENT_WORLD_NVIDIA_SMI`. Kaiba takes `KAIBA_PROC_DIR`, `KAIBA_DRM_DIR` and `KAIBA_NVIDIA_SMI`. With a custom proc directory and no `*_NVIDIA_SMI`, `nvidia-smi` is never run, so a test cannot read the real host. `nvidia-smi` gets 5 seconds and is then killed with SIGKILL.

**Cards.** The ID is the PCI address, lowercase, with a domain of four digits: `0000:03:00.0`.

- `nvidia-smi --query-gpu=pci.bus_id,name,memory.total,memory.used --format=csv,noheader,nounits` (MiB). It prints a domain of eight digits. A value that is not a number is null.
- Every `card<N>` below the DRM directory, with the ID from `PCI_SLOT_NAME` in `device/uevent`. A card without one is skipped.
  - Vendor `0x10de`: covered by `nvidia-smi`. When that did not report it, the card is listed with every value null and `measured: false`.
  - Any other vendor: `mem_info_vram_total`, `mem_info_vram_used`, `mem_info_gtt_total` and `mem_info_gtt_used`. It is **unified** when the GTT total is larger than the VRAM total and neither `mem_busy_percent` nor `pcie_bw` exists. Unified cards count VRAM plus GTT, others VRAM only. A missing file makes that value null.
  - A card whose total is unknown is listed only when a workload or a live claim is on it.
- The name is that of `nvidia-smi`, or `product_name`, or for a unified card the part from `Radeon` on of `model name` in `cpuinfo` with `AMD ` in front, or `GPU <id>`.

**Memory per process.**

- `nvidia-smi --query-compute-apps=gpu_bus_id,pid,used_memory --format=csv,noheader,nounits`. When the query fails, or a line has no number for the memory, that card has `measured: false`.
- Other cards: for every `/proc/<pid>/fd/<n>` that links below `/dev/dri/`, read `/proc/<pid>/fdinfo/<n>`. Skip what cannot be read. Each `(drm-pdev, drm-client-id)` counts once, for the lowest PID that has it. Per region, take `drm-resident-<region>`, else `drm-memory-<region>`, with no unit (bytes), `KiB`, `MiB` or `GiB`. Regions are `vram<digits>` and `local<digits>` (digits optional), plus `gtt` for a unified card and for one with an unknown total.
- An unreadable proc directory makes every card `measured: false`.

**Workload.** The processes of one card with the same name, with their memory added up. The name is the first of these that is not empty after removing characters that cannot be printed, trimming, and cutting to 100 characters:

1. The last path segment of the value of `--model X` or `--model=X`, without `.gguf` (any case).
2. The last path segment of the working directory, without a trailing ` (deleted)`. Not used for `/`, `$HOME`, or a directory directly below `/home` or `/Users`.
3. The last path segment of `argv[0]` up to its first white space. Some programs rewrite their command line into one string, and the rest of it must never get out.
4. `unknown`

No other argument is ever read into a result. Workloads below 256 MiB in total are not listed, unless a live claim is on them. They sort by size in steps of 256 MiB (rounded half up), largest first, then by name.

Unavailable is always null or `measured: false`, never zero.

## 2. Claims

One file per claim in `agent-world/gpu/`, written atomically under the host-wide lock `agent-world/.gpu.lock`. The measurement is taken under the same lock, so two agents cannot reserve the same free memory. The file name is the first 32 hex digits of the SHA-256 of the compact JSON array `[type, pool, target, owner, epic_id]`, plus `.json`.

```jsonc
{"v":1,"type":"use","pool":"0000:01:00.0","target":"example-render","owner":"child:43",
 "epic_id":"example-app-42","need_bytes":null,"measured_bytes":17179869184,
 "acquired_at":"...","renewed_at":"...","expires_at":"..."}
{"v":1,"type":"change","pool":"0000:01:00.0","target":"example-render","owner":"coordinator",
 "epic_id":"example-app-42","state":"pending","reason":"no-room","note":"...",
 "acquired_at":"...","renewed_at":"...","expires_at":"..."}
```

- The holder is `owner` and `epic_id` together, as for leases.
- A claim is over from `expires_at` on. Every `gpu use`, `gpu change` and `gpu release` removes expired claims, and so does `lease reap`. Readers ignore them.
- A program can have memory on several cards. A workload counts as **one program** on two cards when a process is on both, when neither card shows a process of that name, or when the processes of one of them are unknown (`measured: false`, or the card is missing). A change claim on one of them then waits for the use claims of other holders on the other and lets no new one in there, and a change claim that is held stays held when it is renewed. Memory, reservations and releases stay per card.
- The TTL is 10 minutes by default and 60 at most.
- `need_bytes` is the size that the whole workload will have when loaded. What is **reserved** for a workload is its largest `need_bytes` of any live use claim minus its measured bytes, or 0. The sum over a card is its `reserved_bytes`.
- `measured_bytes` is the largest measurement of the workload when the claim was made or renewed, or null while there was none.
- **Changed.** A use claim with `measured_bytes` is `gone` when its workload is not there any more, and `shrunk` when that has less than half of `measured_bytes`. Not when the card has `measured: false`, and not while a change claim on the workload is `held`. Servers also free memory on their own, so this says that something changed and never who did it.
- `reason` is `no-room` (what is needed does not fit), `reconfigure` (other settings are needed) or `wedged` (it does not respond).

### `epic-gate gpu`

`--pool` takes the ID of a card, or a part of its name that only one card has (any case). Only cards that `gpu status` shows are found by name, but an ID finds every measured card. An unknown or ambiguous one exits with 2 and lists the shown cards. When a card is missing because it could not be measured, a live claim's pool ID still works.

| Command | |
| --- | --- |
| `gpu status` | `data.gpus` as in `WorldSnapshot`, plus `pids` per workload, and `data.claims`, the live claims |
| `gpu use --pool P --target N --owner O [--need SIZE] [--epic E] [--ttl-min 10]` | Claims a use, or renews it for the same holder |
| `gpu change --pool P --target N --owner O --reason R --note T [--epic E] [--ttl-min 10]` | Claims a change, or asks again |
| `gpu release --pool P --target N --owner O [--epic E]` | Releases this holder's use and change claims on the workload. Exits with 1 when there are none |

`SIZE` is an integer in bytes or a number with `MiB` or `GiB`: `0`, `21474836480`, `20GiB`, `1.5GiB`.

**`gpu use`**, checked in this order:

| Case | Exit |
| --- | --- |
| Renewal, and the workload is `gone` or `shrunk`. The claim stays as it is. The holder releases it and claims again. `data.changed` says which | 1 |
| New claim, and another holder has a change claim, pending or held | 3 |
| New claim, the workload is not loaded, and another holder's use claim has `need_bytes` above 0. It is being loaded: wait, with or without `--need` | 3 |
| New claim without `--need`, and nothing with this name is on a measured card | 1 |
| `--need` is larger than the card | 1 |
| `--need` reserves more than before, and total, used or per-process memory is unknown | 6 |
| `--need` reserves more than before, and more than total minus used minus everything reserved | 3 |
| Otherwise written. `data.claim`, `data.renewed`, and `data.change`, the change claim another holder is waiting with, or null | 0 |

A renewal without `--need` keeps `need_bytes`. With `--need 0` a holder says that everything is loaded. That is also how to claim a server whose processes cannot be read, such as one of another user: on a card that is measured it would otherwise count as not loaded.

A holder's own held change claim suspends `gone` and `shrunk`, and a renewal then sets `measured_bytes` to the current value instead of the largest.

**`gpu change`:**

| Case | Exit |
| --- | --- |
| Another holder has a change claim | 3 |
| Nothing with this name is on a measured card, and nobody has a claim on it. It is probably a typo, and granting it would protect nothing | 1 |
| Another holder has a live use claim: written as `pending`. Asking again renews it | 3 |
| Otherwise written as `held` | 0 |

A refusal has `data` with what the caller needs to decide: `holders` (`owner`, `epic_id`, `expires_at`), `change`, `free_bytes`, and `gpu`, the card as in `gpu status`. There is no way to force a claim.

**Events.** With a registered `--epic`, a new use claim and a change claim that becomes `held` emit `lease.acquired`, releases emit `lease.released`, and expired claims `lease.reaped`. `data` holds `type`, `pool`, `target` and `owner`. There are no new event kinds.

**`lease reap`** also removes expired claims, and unreadable claim files that are 60 seconds old, and reports them as `data.gpu_reaped`. `--dry-run` applies to both.

**`closeout`** counts a claim file with the epic's ID like a lease, also an expired one, in the check `no_held_leases`.

## 3. Removed lease classes

`gpu-lmstudio` and `gpu-nvidia` are gone from the gate, the contract, Kaiba and the rules. `lease acquire` or `release` of a class that starts with `gpu` exits with 2 and points to `epic-gate gpu`. A leftover directory of any class that this version does not know is reaped by `lease reap` once its own `lease.json` has expired. A live one is left alone: it could belong to a newer version. The code does not name the removed classes.

## 4. Kaiba

```ts
interface WorldGpu {
  id: string; name: string;
  total_bytes: number | null; used_bytes: number | null; reserved_bytes: number;
  measured: boolean;               // false when the memory of single programs is unknown
  workloads: {
    name: string;
    bytes: number | null;          // null when not measured, 0 when not loaded
    reserved_bytes: number;
    uses: { owner: string; epic_id: string | null; changed: "gone" | "shrunk" | null }[];
    change: { owner: string; epic_id: string | null; state: "pending" | "held";
              reason: "no-room" | "reconfigure" | "wedged"; note: string } | null;
  }[];
}
// WorldSnapshot: gpus: WorldGpu[] | null; observed: { class: "emulators"; names: string[] | null }[]
```

- `gpus` is null when neither the DRM directory nor `nvidia-smi` can be read, and `[]` when there is no card.
- Cards sort by ID. `uses` sort by owner, then epic. A live claim on a card that is not listed adds the card with name `GPU <id>`, null values and `measured: false`.
- Claims are read on every tick, the measurement at most every 5 seconds. While a new measurement runs, the last one is served if it is younger than 30 seconds. If it is older, or from the future because the clock was set back, readers wait for the new one, and when that fails they get what a failed first measurement gives, never the old one. A claim that was made or renewed after the measurement is never `changed`, because the measurement is older than what it would be compared with.
- `worldStateKey` rounds every byte value in `gpus` to 256 MiB, so small movements do not push a snapshot to every client. The snapshot itself has exact values.
- `capacity` has no GPU rows, and `observed` only has `emulators`, without `device`.

**World panel.** A group "GPU memory" after "Active leases". Per card: name, `22.0 GiB of 32 GiB`, a progress bar with the reserved part lighter. Per workload: name, size, percent of the card, and below that who uses it, a pill "Changed: gone" or "Changed: shrunk" on a claim it applies to, a waiting or held change with owner, reason and note, or a muted "No claim". Reserved memory says "8.0 GiB reserved". Unknown says "Unknown". No cards says "No GPU found." Nothing overflows at 390px.

## 5. Rules text

`AGENTS.md` gets one line and stays below 23900 bytes. `skills/verify/SKILL.md` has the full rules:

- Claim before using or loading, renew while working (at least every 5 minutes with the default TTL), release right after.
- Loading: pass `--need`, then check with `gpu status` that it appears under the name you claimed. If the name differs, release and claim the real one.
- Change only when what you need does not fit, other settings are needed, or the server does not respond. Never as housekeeping.
- Before a change, check the server's own activity (its status or queue), because people and apps take no claims.
- Never work around a refusal. Ask again every few minutes, which keeps the request alive. If it has not drained after 15 minutes, message the holder's thread when the host can (`t3_thread_send` when the owner is a thread ID), else ask the user.
- When a renewal says a change is waiting, finish the current batch and release.
- When a renewal fails with `gone` or `shrunk`, stop, look at `gpu status`, release, and claim again before going on. Nobody is blamed for it.
- `--owner` is the thread ID, or another name that is unique on the host. A shared name makes two agents one holder.
- A held change expires too, and `gpu use` does not extend it. Renew it with `gpu change`, also right before every unload, reload, restart or restore, and go on only with exit 0.
- A workload that is listed on several cards is claimed on each of them.
- For `no-room`, claim the needed workload once the memory is free, then release the change. Never hold a change while waiting for a claim on another workload, because two agents could wait for each other.
- When done, restore the previous model and settings under a change claim. If others use them by then, leave everything and report it.
- Claims bind agents that follow them. They are not a security boundary.

`skills/babysit`, `skills/kaiba` with its templates, the contract and `README.md` match this. Emulators stay leases with capacity 3. An emulator from a repo's own pool tool needs no second lease.

## Error handling

A corrupt claim file is ignored by readers and reaped after 60 seconds. A failed write exits with 1 and leaves the earlier file. `nvidia-smi` that hangs costs 5 seconds and yields unknown. All output stays one JSON object.

## Testing

- Golden host fixture read by both implementations, with the same `gpus`.
- Gate: every row of the two tables, parallel reservations for the same free memory (exactly one wins), drain and grant, TTL expiry, detection and its three exceptions, closeout, reap, leftovers of unknown classes.
- Kaiba: measurement rules, claim merging, schema, state key, cache, panel at desktop and 390px width.
- A smoke run on a real host with a temporary state directory, without touching any server.

## Out of scope

T3 messaging code, hooks or wrappers that block commands, automatic unloading, GPUs split into partitions, macOS and Windows.
