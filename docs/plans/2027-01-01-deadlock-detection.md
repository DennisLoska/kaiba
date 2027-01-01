# Plan: deadlock detection (#160)

Spec: `docs/specs/2027-01-01-deadlock-detection-design.md`. Failing tests first, then the code. Gate tests run
the `bin/epic-gate` of the worktree against temporary state, never the live directory. One PR: the gate does
not ship without the view.

## Task 1: gate and contract

Files: `bin/epic-gate`, `test/epic-gate.sh`, `contracts/epic/v1/README.md` (new section 2.7, exit 4, release
rules, `WorldWait` in section 5), `contracts/epic/v1/fixtures/**`.

1. Contract and fixtures first, as task 2 reads them: wait files in `agent-world/waits`, `world.json`.
2. `Ask`: kind, class, scope, device, type, pool, target, need, owner, epic. Made from arguments or from a
   wait. `obstacle(ask, world)` returns the reason and the holders, or None. It is pure and the only
   decision, for the caller and for stored waits. For a GPU it builds `GpuTurn` from the ask and a
   filtered list of claims. The existing `check_*` functions keep their messages, order and exit codes.
3. Both locks, wait files, giving up, reaping.
4. `stuck(world, caller)`: the loop of the spec over `obstacle`. Exit 4.
5. `ahead(ask, world)`: turns, called right before something new is written.
6. Limits for holding while waiting, warnings about owners, `renewed: false`.

Tests: `cycle-lease-gpu`, `cycle-two-workloads` (no pending file is left), `cycle-same-workload`, `cycle-three`,
`cycle-memory` (with and without a busy third holder), `busy-holder`, `one-slot-busy`, `wait-expires`,
`old-pending`, `victim-not-twice`, `turn-slot`, `turn-device`, `turn-space`, `turn-circle`, `no-room-flow`,
`renewal-keeps-wait`, `give-up`, `two-cards-turn`, `hold-limit`, `identity`, `release-does-not-measure`,
`old-and-new` (the version of `origin/master` and this one on the same state).

## Task 2: Kaiba server and shared code (after step 1 of task 1)

Files: `kaiba/src/shared/{contracts,schemas}.ts`, `kaiba/server/{world,gpu,config}.ts`,
`kaiba/server/waits/**`, `kaiba/tests/{server,shared}/**`, base fields of `kaiba/e2e/fixture-server.ts`.

Waits in the snapshot, in the waits of the nodes, and the false warning of #166.

## Task 3: Kaiba page (after task 2)

Files: `kaiba/src/client/{world,alerts,dashboard,lib}/**`, `kaiba/src/styles.css`, `kaiba/tests/client/**`,
`kaiba/e2e/**`. The card, the counts, the alerts, browser tests for a chain, a circle and the quiet state.

## Task 4: rules for agents (after task 1)

Files: `AGENTS.md` (at most 24576 bytes), `skills/{verify,babysit,kaiba}/**`, `README.md`,
`test/epic-skills.sh`. Exit 4, the order, one identity, #148 and the two sentences of #166.
