# GPU Memory Claims Implementation Plan

> **For agentic workers:** REQUIRED SKILL: invoke the dispatch skill via the skill tool to implement this plan task-by-task. Execution is subagent-driven only: never execute inline. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the two exclusive GPU leases with measured, shared `use` and exclusive `change` claims on the memory of workloads, managed by `epic-gate` and shown by Kaiba.

**Auto-approved:** auto-approve: true

**Architecture:** `docs/specs/2026-12-31-gpu-memory-claims-design.md` is the source of every rule and number. `bin/epic-gate` measures the host and writes one file per claim under one lock. `kaiba/server/gpu.ts` measures with the same rules, reads the claims and adds `gpus` to `WorldSnapshot`. A golden host in `contracts/epic/v1/fixtures/gpu-host/` holds both implementations together.

**Tech Stack:** Python 3.8+ standard library, Bun, TypeScript, SolidJS, Playwright, bash. No new dependencies.

**Rules for every task:** no em-dash (U+2014) anywhere, no private names, no home directory other than `/home/user`, `TMPDIR=~/.cache/agent-tmp/gpu-claims` for heavy output, never touch a real server or `epic-gate` state of this host.

---

## Files

| File | Responsibility |
| --- | --- |
| `contracts/epic/v1/fixtures/gpu-host/` | Synthetic host: `proc/`, `drm/`, `nvidia-smi`, `gpus.csv`, `apps.csv` |
| `contracts/epic/v1/fixtures/agent-world/gpu/*.json` | Eight claims at the time of `world.json` |
| `contracts/epic/v1/fixtures/world.json` | `gpus` added, `observed` and `capacity` without GPUs |
| `contracts/epic/v1/README.md` | Contract: paths, 2.5 without the classes, new 2.6 for claims, 3 for commands, 5 for `gpus` |
| `bin/epic-gate` | Measurement, claims, `gpu` commands, reap, closeout |
| `test/epic-gate.sh` | Gate tests, a new section for GPU claims |
| `kaiba/server/gpu.ts` | Measurement, claim reading, `gpus` view, cache |
| `kaiba/server/observed.ts` | Emulators only |
| `kaiba/server/world.ts`, `config.ts`, `main.ts` | Wiring, `worldStateKey` rounding |
| `kaiba/src/shared/contracts.ts`, `schemas.ts` | Types and validation |
| `kaiba/src/client/dashboard/GpuMemory.tsx`, `gpu.ts`, `WorldPanel.tsx`, `world.ts` | Panel group and its text |
| `AGENTS.md`, `skills/{verify,babysit,kaiba}`, `README.md`, `test/epic-skills.sh` | Rules text |

### Golden host (exact content)

- `nvidia-smi` (executable `sh` script): `--query-gpu=*` as first argument prints `gpus.csv` next to it, `--query-compute-apps=*` prints `apps.csv`, anything else exits with 2.
- `gpus.csv`: `00000000:01:00.0, Example Dedicated GPU, 32768, 22528`
- `apps.csv`: `00000000:01:00.0, <pid>, <MiB>` for 4101 16384, 4102 640, 4103 640, 4104 128
- `proc/<pid>/cmdline` is NUL separated with a NUL at the end, `cwd` and `fd/<n>` are (dangling) symlinks:

| PID | cmdline | cwd | DRM clients |
| --- | --- | --- | --- |
| 4101 | `python`, `main.py` | `/srv/example-render` | |
| 4102, 4103 | `python`, `serve.py` | `/srv/example-voice` | |
| 4104 | `python`, `small.py` | `/srv/example-small` | |
| 4201 | `/srv/server/example-server`, `--api-key`, `example-secret`, `--model`, `/srv/models/Example-Chat-35B.GGUF` | `/srv/server` | `fd/7` and `fd/8` to `/dev/dri/renderD129`, both client 71 |
| 4202 | `example-shell` | `/srv/example-shell` | `fd/7` to `/dev/dri/renderD129`, client 71 again (inherited) |
| 4301 | one string: `/usr/lib/example-browser/example-browser --type=gpu-process --user-data-dir=/home/user/private` | `/home/user` | `fd/5` to `/dev/dri/card1`, client 72 |

- `fdinfo` of client 71: `drm-driver:	amdgpu`, `drm-client-id:	71`, `drm-pdev:	0000:02:00.0`, `drm-total-gtt:	30000000 KiB`, `drm-resident-vram:	131072 KiB`, `drm-memory-vram:	1 KiB`, `drm-resident-gtt:	22912 MiB`, `drm-memory-gtt:	1 KiB`, `drm-memory-cpu:	999 MiB`. The `1 KiB` lines prove that `resident` wins.
- `fdinfo` of client 72 only has the older keys: `drm-memory-vram:	64 MiB`, `drm-memory-gtt:	458752 KiB`.
- `drm/card0/device/`: `vendor` `0x10de`, `uevent` with `PCI_SLOT_NAME=0000:01:00.0`.
- `drm/card1/device/`: `vendor` `0x1002`, `PCI_SLOT_NAME=0000:02:00.0`, `product_name` `Example Integrated GPU`, `mem_info_vram_total` 536870912, `mem_info_vram_used` 268435456, `mem_info_gtt_total` 115964116992, `mem_info_gtt_used` 25501368320.
- `drm/card2/device/`: `vendor` `0x1002`, `PCI_SLOT_NAME=0000:03:00.0`, `mem_busy_percent` 0, `mem_info_vram_total` 8589934592, `mem_info_vram_used` 1073741824, `mem_info_gtt_total` 34359738368, `mem_info_gtt_used` 104857600.
- `drm/card1-DP-1/status` `connected` (a connector, not a card).

### Golden claims (`agent-world/gpu/<name>.json`, name from the spec)

All of 2026-01-05. `D` is `0000:01:00.0`, `I` is `0000:02:00.0`.

| type | pool | target | owner | epic | need | measured | acquired, renewed, expires |
| --- | --- | --- | --- | --- | --- | --- | --- |
| use | D | example-render | child:43 | example-app-42 | null | 17179869184 | 11:00, 11:10, 11:20 |
| use | D | example-render | example-batch | null | null | 17179869184 | 11:07, 11:07, 11:17 |
| use | D | example-voice | example-batch | null | null | 4294967296 | 11:08, 11:08, 11:18 |
| use | D | example-train | child:45 | example-app-42 | 8589934592 | null | 11:11, 11:11, 11:21 |
| use | I | Example-Chat-35B | child:44 | example-app-42 | null | 24159191040 | 11:09, 11:09, 11:19 |
| change | I | Example-Chat-35B | coordinator | example-app-42 | pending, `reconfigure`, "Needs a longer context" | | 11:12, 11:12, 11:22 |
| use | I | example-music | child:46 | example-app-42 | null | 6442450944 | 11:06, 11:06, 11:16 |
| use (expired) | D | example-render | example-old | null | null | 17179869184 | 10:50, 10:50, 11:00 |

### Golden `gpus` in `world.json`

1. `0000:01:00.0`, `Example Dedicated GPU`, total 34359738368, used 23622320128, reserved 8589934592, measured. Workloads: `example-render` 17179869184 used by `child:43` (example-app-42) and `example-batch` (null); `example-voice` 1342177280 used by `example-batch`, `shrunk`; `example-train` 0, reserved 8589934592, used by `child:45`.
2. `0000:02:00.0`, `Example Integrated GPU`, total 116500987904, used 25769803776, reserved 0, measured. Workloads: `Example-Chat-35B` 24159191040 used by `child:44`, change `pending` by `coordinator`; `example-browser` 536870912 without a claim; `example-music` 0 used by `child:46`, `gone`.
3. `0000:03:00.0`, `GPU 0000:03:00.0`, total 8589934592, used 1073741824, reserved 0, measured, no workloads.

Remove the `gpu-lmstudio` lease fixture and its entries in `leases`, `capacity` and `observed`. To keep a stale lease in the fixture, add `emulators__0.lock` with owner `example-batch`, null epic, acquired and renewed 10:20, expires 10:50. `capacity.emulators.used` becomes 2.

---

### Task 1: Contract, fixtures and gate

**Files:** `contracts/epic/v1/**`, `bin/epic-gate`, `test/epic-gate.sh`, the class list in `test/epic-skills.sh:120`

- [ ] **Step 1 (`tester`):** write the golden fixtures above. In `test/epic-gate.sh`, replace `gpu-lmstudio` in the lease tests by `heavy-tmp-db` with `AGENT_WORLD_CAP_HEAVY_TMP_DB=1`, drop 7k, use `emulators` in 14e, and export the golden host for the whole file so that no test reads this machine:

```bash
export AGENT_WORLD_PROC_DIR="$FIXTURES/gpu-host/proc"
export AGENT_WORLD_DRM_DIR="$FIXTURES/gpu-host/drm"
export AGENT_WORLD_NVIDIA_SMI="$FIXTURES/gpu-host/nvidia-smi"
```

  Add a section "GPU memory claims" with these tests. Tests that change the host copy it to `$TMPROOT` first.

  1. `gpu status` with the golden claims (copied, live ones with `expires_at` in 2099) returns exactly `world.json`'s `gpus` after removing `pids`. The output never contains `example-secret` or `private`.
  2. `use` by A and by B on `example-render` both exit 0. A again gives `renewed: true` and still one file for A.
  3. `use` without `--need` on `nope` exits 1. With `--pool nope` exits 2. `--pool dedicated` finds the card, `--pool example` is ambiguous and exits 2.
  4. `use --need 8GiB` on `new-a` by A exits 0. Then B with `--need 8GiB` on `new-b` exits 3 (2 GiB left) and `data.free_bytes` is 2147483648. B on `new-a` exits 3 with and without `--need` (somebody loads it). `--need 40GiB` exits 1.
  5. Twenty parallel `use --need 6GiB` with different targets and owners: exactly one exits 0, nineteen exit 3.
  6. With `AGENT_WORLD_NVIDIA_SMI=/bin/false`: `use --need 1GiB` on the card's ID exits 6, a claim of a live holder renews with exit 0, `status` shows `measured: false` and null bytes.
  7. Drain: A uses. B's `change` exits 3, `pending`, `data.holders` names A. C's `use` exits 3. A's renewal exits 0 and `data.change.owner` is B. A releases. C's `use` still exits 3. B's `change` exits 0, `held`. C's `change` exits 3. B releases, C's `use` exits 0.
  8. The requester's own use claim does not block its change. `change` on `nope` exits 1. `--reason because` exits 2. A missing `--note` exits 2.
  9. Detection: A uses `example-render`. With the process gone from `apps.csv`, renewal exits 1 with `data.changed` `gone`, twice in a row. With 4096 MiB it is `shrunk`. With 8192 MiB (exactly half) it renews. With `/bin/false` as `nvidia-smi` it renews. While A holds a `change` it renews and `measured_bytes` is the new value. After growth to 20480 MiB a renewal raises `measured_bytes`.
  10. Expired claims: a use claim in the past blocks nobody. `lease reap --dry-run` lists it in `data.gpu_reaped` and keeps the file, `lease reap` removes it. A corrupt file older than 60 s is reaped, a fresh one is not, and neither breaks `gpu status`.
  11. `--ttl-min 0` and `61` exit 2. `release` by another owner exits 1.
  12. With `--epic`, acquiring and releasing append `lease.acquired` and `lease.released` with `data.pool` and `data.target`. `closeout` fails `no_held_leases` while a claim of the epic exists.
  13. `lease acquire gpu-anything` exits 2 and the error contains `epic-gate gpu`. A directory `leases/oldclass__0.lock` with an expired lease of class `oldclass` is reaped, one that is live is kept, and `lease list` works with both.
  14. Cards: a unified card without `product_name` and with `cpuinfo` `model name : EXAMPLE CPU w/ Radeon 700M` is `AMD Radeon 700M`. A card with vendor `0x10de` that `nvidia-smi` does not report is listed with null values.
- [ ] **Step 2 (`tester`):** `bash test/epic-gate.sh </dev/null` fails in the new section because `gpu` is not a command.
- [ ] **Step 3 (`implementer-deep`):** implement sections 1 to 3 of the spec in `bin/epic-gate`. Reuse `FileLock`, `write_json_atomic`, `rec`, `one_of`, `emit_pass`, `check_failure`, `emit_lease_event`. Public seams, so later work can find them: `measure_gpus() -> list of cards`, `workload_name(argv, cwd)`, `class GpuLock(FileLock)`, `read_gpu_claims()`, `gpu_view(cards, claims, now)`, `cmd_gpu_status|use|change|release`. Update the contract: section 1 paths, 2.5, a new 2.6 "GPU claim", 3 (exit 3 also covers claims, the four commands, reap, closeout), 5 (`WorldGpu`, `observed`), and the fixtures table.
- [ ] **Step 4 (`implementer-deep`):** `bash test/epic-gate.sh </dev/null` and `bash test/epic-skills.sh </dev/null` and `bash test/public-hygiene.sh` pass. Smoke on the host with a temporary `XDG_STATE_HOME` and `gpu status`.
- [ ] **Step 5:** commit `feat(epic-gate): claim GPU memory per workload`.

### Task 2: Kaiba

**Files:** as in the table, tests in `kaiba/tests/**`, `kaiba/e2e/{dashboard,live-stack}.e2e.ts`

- [ ] **Step 1 (`tester`):**
  - `tests/server/gpu.test.ts`: `readGpus` over the golden host and golden claims at `2026-01-05T11:15:00.000Z` equals `world.json`'s `gpus`. Measurement rules of the spec that the golden host does not cover: failed `nvidia-smi`, a line without a number, the domain of eight digits, an unreadable proc directory, `null` when nothing can be read and `[]` without cards, `Radeon` from `cpuinfo`, the name rules one by one, no custom proc directory ever runs `nvidia-smi` without `KAIBA_NVIDIA_SMI`. Claims: expired, corrupt and symlinked files are ignored, a claim renewed after the measurement is not `changed`, a held change suppresses `changed`, a claim on an unlisted card adds it. Cache: a second read within 5 s does not measure again but does see a new claim, and after 5 s it answers with the old measurement while the new one runs.
  - `tests/server/world-system.test.ts`, `observed.test.ts`, `tests/shared/schemas.test.ts`: `observed` with emulators only and without `device`, no GPU classes in `LEASE_CLASSES`, `gpus` validation (nullable, enum values, negative bytes rejected), `worldStateKey` equal for a movement of 10 MiB inside a step and different for 512 MiB, for a new owner and for a change of state.
  - `tests/client/dashboard/gpu.test.ts` for the text helpers.
  - `e2e/dashboard.e2e.ts`: the golden cards and workloads in the panel, `gpus: null`, `[]`, unknown values without any `0`, and long names of cards, workloads, owners and notes without overflow (both projects, one of which is 390px wide).
  - `e2e/live-stack.e2e.ts`: `epic-gate gpu use` on the golden host reaches the open page, and `release` removes it.
- [ ] **Step 2 (`tester`):** `bun test` fails for the missing module and fields.
- [ ] **Step 3 (`implementer-deep`):** section 4 of the spec. `kaiba/server/gpu.ts` exports `measureGpus(options)`, `readGpuClaims(dir)`, `gpuView(measurement, claims, nowIso)` and `readGpus(options)`. `config.ts` gets `gpuDir` (`KAIBA_GPU_DIR`, default `<agent-world>/gpu`) and `nvidiaSmi` (`KAIBA_NVIDIA_SMI`, default `nvidia-smi` with the real `/proc`, else null). Remove the GPU probes from `observed.ts`.
- [ ] **Step 4 (`implementer-deep`):** `cd kaiba && bun test && bun run typecheck && bun run build && bun run build:e2e && bun run verify:e2e --workers=1`
- [ ] **Step 5:** commit `feat(kaiba): show GPU memory and its claims`.

### Task 3: Rules text

**Files:** `AGENTS.md:11`, `skills/verify/SKILL.md`, `skills/babysit/SKILL.md` and its `references/commands-and-templates.md`, `skills/kaiba/SKILL.md` and `references/templates.md`, `README.md`, tests in `test/epic-skills.sh`

- [ ] **Step 1:** replace the bullet in `AGENTS.md` by: ``- Emulators: `epic-gate lease`. GPU: `gpu use` to run/load, `gpu change` to unload/restart, per `verify`; exit 3 = wait.`` The file stays below 23900 bytes.
- [ ] **Step 2:** write section 5 of the spec into `skills/verify/SKILL.md`, and short pointers to it elsewhere. No product names.
- [ ] **Step 3:** `test/epic-skills.sh` checks that every `epic-gate gpu` command in the skills uses only flags of the contract, as it does for the others, and that `verify` says that claims are not a security boundary.
- [ ] **Step 4:** every `test/*.sh` passes. Commit `docs(harness): GPU claim rules for agents`.

### Task 4: Pictures and full verification

- [ ] `cd kaiba && bun run build:e2e && bun scripts/showcase.ts`, look at `docs/assets/kaiba-dashboard-*.png`, commit only the dashboard pictures.
- [ ] All of Kaiba's checks and every `test/*.sh` once more on the final HEAD, without piping an exit code away.
