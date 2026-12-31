# Lease Truth Design

**Status:** auto-approve: true (approved by the plan of epic #132, issue #157)
**Date:** 2026-12-31
**Risk tier:** T2 (standard)

## Problem

Seen on a live host: three emulators ran with two leases, and Kaiba said nothing, because it compared counts. The one without a lease was nine days old. Two GPU programs held memory without a claim, and it could not be seen whether they worked or only sat there. `heavy-tmp-db` was full (2 of 2) while `/tmp` was 12% used.

## Decisions

| Topic | Decision |
| --- | --- |
| Emulators | A lease names its device. Kaiba matches every running emulator with the lease that names it, and shows age, holder, or why nobody holds it |
| GPU | Kaiba measures whether a workload worked in the last minute. Idle memory without a claim is normal. Work without a claim gets a warning |
| `heavy-tmp-db` | Admission by free temp space against a declared size. The fixed count is gone |

Kaiba only reads. Neither Kaiba nor `epic-gate` ever stops an emulator or a GPU program.

### `heavy-tmp-db`: why by size

The count of 2 had no recorded reason. What can go wrong is a full temp file system, which is RAM on many hosts. A count does not measure that: two tiny databases block a third, and two huge ones still fill it. Alternatives: a higher or configured count has the same flaw, and removing the class leaves nobody to stop several children that start large databases at the same moment, when the free space still looks fine to each of them. That moment is the one thing a declared size protects, so the class stays.

## 1. Lease fields

`lease.json` gets two fields that only some classes use. Both are optional when read, so files of older versions stay valid, and older versions ignore them. Writers write each one only for its class.

| Field | Class | Value |
| --- | --- | --- |
| `device` | `emulators` | `emulator-<port>`, the serial that `adb devices` shows, or null when not named yet |
| `need_bytes` | `heavy-tmp-db` | Declared size in bytes |

### `epic-gate lease acquire emulators [--device emulator-5554]`

- `--device` matches `\Aemulator-[0-9]{4,5}\Z`, and only this class takes it (also for `release`). Otherwise exit 2.
- A holder can lease several emulators, one lease per device:
  - Same holder and same device: renews.
  - Same holder has a lease without a device: renews that one and names it.
  - Same holder has only leases for other devices: a new lease in a new slot.
  - Without `--device`: renews the only lease of the holder. With several, exit 2 and a message that lists the devices.
- When a live lease of another holder names the device, in either source: exit 3, and the message names the holder. A stale one does not count.
- `lease release emulators` without `--device` releases the only lease, with several it exits with 2. With `--device` it releases the one that names it, else exit 1.
- Capacity stays 3 and counts leases, as today.
- An `emu-pool` lease has the device `serial`, else `emulator-<port>` from an integer `port`, else null. A value that does not match the pattern is null.
- `lease list` shows `device` and `need_bytes` for every lease, null when there is none.

### `epic-gate lease acquire heavy-tmp-db [--need SIZE]`

- `SIZE` as for `gpu use`. The default is 2 GiB, also for a lease file without `need_bytes`. Below 1 byte is exit 2. Only this class takes `--need` on `lease acquire`.
- The temp directory is `AGENT_WORLD_TMP_PATH`, else `/tmp`.
- **Limit:** 80% of the total size of that file system, rounded down. systemd lets one user fill 80% of `/tmp` and then fails with a full quota that `df` does not show.
- **Reserved:** the sum of `need_bytes` of every lease of the class, also stale ones until they are reaped, plus 2 GiB for each lease directory without a valid `lease.json`.
- Room is limit minus used minus reserved. `used` is total minus free blocks (`f_blocks - f_bfree`), as Kaiba shows it.
- A database that was filled already counts twice, in used and in reserved. That can refuse too early, never too late.

| Case | Exit |
| --- | --- |
| The size does not fit even into an empty file system (more than the limit) | 1 |
| The file system cannot be read | 6 |
| More than the room, after reaping stale leases of the class | 3 |
| Renewal without `--need`, or with one that is not larger: written | 0 |
| Renewal with a larger `--need`: the difference must fit, else 3 and the lease stays as it was | 0 or 3 |

- Slots are the lowest free number, without an upper end. `AGENT_WORLD_CAP_HEAVY_TMP_DB` has no effect any more.
- The refusal says needed, free, reserved and limit in readable sizes, and has them as `data.need_bytes`, `data.used_bytes`, `data.reserved_bytes`, `data.limit_bytes`.

## 2. Kaiba: emulators

```ts
observed: { class: "emulators"; devices: {
  name: string;                  // the AVD
  serial: string | null;         // "emulator-5554"
  started_at: string | null;
  holder: { owner: string; epic_id: string | null; source: "agent-world" | "emu-pool" } | null;
  unheld: "no-lease" | "expired" | "holder-gone" | "unclear" | null;  // null exactly when there is a holder
}[] | null }[]
```

It replaces `names`. `null` still means that the probe is unavailable.

**Probe.** An emulator is a process as today (`qemu-system-*` below `/emulator/`, with an AVD from `-avd X`, `-avd=X` or `@X`).

- `serial`: `emulator-<n>` from `-port N`, or the first number of `-ports N,M`. Else `port.serial` in `<runtime dir>/avd/running/pid_<pid>.ini`, where the emulator itself writes it. The runtime directory is `XDG_RUNTIME_DIR`, and is only read when the process directory is the real `/proc`. Else null.
- `started_at`: field 22 of `/proc/<pid>/stat` (the name in field 2 can hold spaces and brackets) in ticks of 1/100 s after `btime` in `/proc/stat`. `btime` moves by a second when the clock is adjusted, so an earlier value is kept while the difference is below 5 seconds. Else null.
- Sorted by name, then serial. At most 20. Two processes with one name are two devices.

**Match**, for each device, in this order. Leases are those of the class `emulators` in the snapshot:

1. A live lease names its serial: that is the holder.
2. A stale lease names its serial, and did not end before the emulator started: `holder-gone` when `expires_at` is still ahead (its process is gone), else `expired`. The newest `expires_at` wins.
3. A live lease names no device, or this device has no serial and a live lease names one that no running device has: `unclear`. It is not a warning, because the lease may be the one.
4. `no-lease`.

`WorldLease` gets `device: string | null` and `need_bytes: number | null`.

**What the panel says.** One row per device: name, serial, age ("up 9d 2h", from the clock of the server), holder. Without a holder a warning "Nobody holds it" and the reason:

| `unheld` | Text |
| --- | --- |
| `no-lease` | No lease names it. It was started outside the gate, or left running after its lease was released or reaped. |
| `expired` | Its lease expired while it kept running. |
| `holder-gone` | Left behind: the process that held it is gone. |
| `unclear` | Muted, no warning: "Holder unclear. A lease is held that does not say for which device." |

## 3. Kaiba: GPU activity

`WorldGpu.workloads[]` gets `activity: "active" | "idle" | null`. It is **active** when one of its processes used the card in the last 60 seconds, **idle** when it did not, and **null** when that is unknown. It is also null when `bytes` is null or 0. Only Kaiba reports it, because one single measurement cannot tell.

- **NVIDIA:** `nvidia-smi pmon -c 1 -s u`, in the same measurement. Columns by the names in the first line that starts with `# gpu`. The index is the position of the card in the output of `--query-gpu`. A process is busy when `sm`, `enc` or `dec` is 10 or more. `-` is 0. A failed query, a missing column, or a process that is not listed is unknown.
- **DRM:** the sum of every `drm-engine-<name>: <n> ns` of a client (not `drm-engine-capacity-*`) grows while it works. A workload is busy when its clients together grew by 10% or more of the time between two measurements. A client that was not there before counts with all it has. The first measurement, and one more than 60 seconds after the last, say nothing. A client without such a line counts as 0 only with the driver `amdgpu`, which leaves out engines that were never used. With another driver, or when its process has `/dev/kfd` open (compute work that these counters miss), it can be busy but never idle: null instead.
- Busy at one measurement keeps a workload active for 60 seconds, so a pause between two batches does not flicker.
- 10% keeps the desktop itself, which measures about 1%, from being reported.

**What the panel says** for a workload that nobody claims:

| State | Text |
| --- | --- |
| `active`, no use claim, no held change | Warning pill "In use without a claim" |
| `idle`, no claim | Muted "Loaded and idle" |
| `null`, no claim | Muted "No claim" |

## 4. Kaiba: temp space

- `capacity` has no row for `heavy-tmp-db`, as it has none for GPUs.
- `tmp` gets `limit_bytes` and `reserved_bytes`, by the rules of section 1.
- The bar of `/tmp` shows the reserved part lighter, like that of a GPU, and says "2.0 GiB reserved" when that is not 0. A `heavy-tmp-db` lease row shows its size, and an emulator lease row its device.

## 5. Rules

Every path that starts an emulator takes the lease first: a boot by hand, a script of the repo, a test runner, and a device tool that boots one. The lease names the device, is renewed while it runs, and is released only after the emulator was stopped. An emulator found running that nobody holds is reported, never stopped.

## Out of scope

Stopping anything. Counting unleased emulators against the capacity. A trace of released and reaped leases.
