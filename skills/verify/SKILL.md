---
name: verify
description: Use when about to claim work is complete, fixed, or passing, before committing, pushing, or filing a PR - says "done", "passing", "fixed", "should work now", or oneshot Phase 4. Requires running verification commands and confirming output before any success claim; evidence before assertions always
---

# Verify

## Step 0: Harness Bootstrap

If `# Kaiba - Cybernetic SDLC Harness` (`HARNESS.md`) or the active provider profile (`PROVIDERS.md`) is not already loaded in this session, read `../_harness/HARNESS.md` and `../_harness/PROVIDERS.md` (or `../../HARNESS.md` and `../../PROVIDERS.md`) relative to this skill's directory before acting.

**Context-scoped effort ceiling:** Non-council work, including driver sessions, defaults, advisory/design work, task-reviewer, fixing and testing, must never request or inherit effort above `high`. Only runtime council reviewer-a/b/c seats and fresh captain rulings may use profile-configured `xhigh`; council is the only skill permitting above high, with maximum `xhigh`. `max`, `ultra`, `ultrathink`, `ultracode`, and equivalent higher levels are forbidden everywhere. Verify provider capabilities before dispatch; use explicit provider-native options from `PROVIDERS.md`. Models without `xhigh` support use explicit `high` in council. Unknown/unsafe defaults require an explicit safe option or an unreachable rung; non-council defaults must be verified at most `high`. Shared reviewer contracts do not grant task reviews the council exception. Invoking a skill never changes the driver session or its ceiling.

Claiming work is complete without verification is dishonesty, not efficiency.

**Core principle:** evidence before claims, always.

**Standalone usability:** works standalone across all supported hosts and providers without requiring `oneshot-state.md` or a full `oneshot` run.

**Violating the letter of this rule is violating the spirit of this rule.**

## The Iron Law

```
NO COMPLETION CLAIMS WITHOUT FRESH VERIFICATION EVIDENCE
```

If you haven't run the verification command on the current state, you cannot claim it passes.

## The Gate Function

```
BEFORE claiming any status or expressing satisfaction:

1. IDENTIFY: What command proves this claim?
2. RUN: Execute the FULL command (fresh, complete)
3. READ: Full output, check exit code, count failures
4. VERIFY: Does output confirm the claim?
   - If NO: State actual status with evidence
   - If YES: State claim WITH evidence
5. ONLY THEN: Make the claim

Skip any step = lying, not verifying
```

## Runtime & Process Cleanup

### Ownership & Scope Rules

- Before launching or acquiring a runtime resource, establish ownership by the current session, worktree, or run and identify a scoped teardown or release mechanism.
- Shared emulators: every path that starts one takes its lease first, whether you boot it by hand, through a script of the repo or a test runner, or with a device tool. Follow the rules for leases and claims below.
- Shared temp databases, migrations and merges: take the lease first, by the same rules.
- Tests, builds and emulators: start them with `epic-gate run`, by the rules for CPU threads below.
- Dev servers, watchers, and scripts that open a browser: start them with `epic-gate start`, by the rules for processes below.
- Shared GPU workloads: follow the same rules and those for GPU memory claims before running, loading, unloading, reconfiguring or restarting one.
- Record sufficient identity to stop, release, and verify the resource (task handles, process identities, daemon instances, lease identifiers, device session identifiers, browser tab identifiers).
- Persist `runtime_resource:` handle records outside the working tree under `$(git rev-parse --git-dir)/info/runtime-resources/` scoped per run as `$(git rev-parse --git-dir)/info/runtime-resources/<run-id>/<task-id>.log` (or a driver-supplied durable absolute path outside the working tree, which is **required** when dispatching isolated worktree children with `isolation: "worktree"` so handles stay in the driver's git dir; never inside the repository working tree and never committed or `git add -f`'d). Define `<run-id>` as the persisted `run_id:` from `oneshot-state.md` during a pipeline run, or a session-/worktree-scoped identifier (such as a session ID or timestamp-slug) during standalone `verify` runs. Include run/session/worktree identity, resource class, handle/identity, and the scoped teardown and status-check mechanism before/upon acquisition, record release/reconciliation status, remove reconciled per-run handle files on verified final cleanup while preserving any blocked or explicitly retained records, and on resume positively re-establish ownership and current identity before teardown (never trust a stale PID or release a reassigned resource).
- Discover project-native lifecycle and teardown hooks from target-repository documentation, manifests, scripts, or build-tool configuration. Never assume a fixed OS, language, framework, or build tool.
- Delegated seats own cleanup of resources they acquire; the driver owns final reconciliation and the final cleanup gate.
- **Never** kill unrelated processes, system services, physical devices, or another worktree's/session's active resources or leases. Blanket kills (`pkill -f`, `killall`) are forbidden.
- If ownership cannot be positively established, do not terminate the resource; report the uncertainty as a cleanup blocker.
- Prefer graceful shutdown/release. If graceful teardown fails, use only permitted, targeted escalation against a positively identified run-owned resource. A failing cleanup hook never authorizes broader termination, and a project-documented command never overrides the ownership boundary.

### Leases and claims

Resolve `epic-gate` with `command -v epic-gate`, then `../../bin/epic-gate` relative to the skill directory.

- **One identity** for every lease and claim: in an epic `child:<key>` or `coordinator` with `--epic <epic-id>`, else your thread ID without `--epic`. Who uses the same pair can change and release what is yours.
- **Order:** take several resources in this order: `emulators`, `heavy-tmp-db`, GPU workloads by card and then name, `repo-migration`, `repo-release`, and CPU threads last.
- **Exit 3:** wait, and ask again at least every 5 minutes. That keeps your place in the line.
- **Exit 4:** never wait, it would never end. Finish or release what the error names, and also all that comes later in the order than the first thing you still need. Then take it again in the order.
- **Give up** what you no longer want, also when you only wait for it: `epic-gate lease release <class> --owner <owner> [--epic <epic-id>]` with the same `--scope` or `--device`, or `epic-gate gpu release` as below.
- **Renew** a lease by acquiring it again. It expires after 30 minutes. Release it right after use.
- **`heavy-tmp-db`:** `--need` is the total of all your databases. Only `/tmp` (or `AGENT_WORLD_TMP_PATH`) is measured, so a database in a `TMPDIR` on another file system needs no lease.
- **`emulators`:** pick a free port, lease that device, and only then boot on it (`-port <port>`). Release it only after you stopped the emulator. Only when a tool picks the port and you have no emulator lease yet, not even an expired one, acquire without `--device`, boot, and acquire again with `--device` as soon as `adb devices` shows the serial. With an emulator lease, acquiring without `--device` only renews that one. An emulator leased through a repo's own pool tool, such as `emu-pool`, needs no second lease. One that you find running without a holder is not yours: report it, never stop it.

```bash
epic-gate lease acquire emulators --device emulator-<port> --owner <owner> [--epic <epic-id>]
epic-gate lease release emulators --device emulator-<port> --owner <owner> [--epic <epic-id>]
```

### CPU threads

All agents of a host share its CPU. Start every test suite, browser test, build and emulator through the queue, also a targeted one that takes more than a few seconds. It waits for free threads, holds the job to them, and frees them however it ends.

```bash
epic-gate run --class unit -- bun test
epic-gate run --class e2e -- bunx playwright test --workers={workers}
epic-gate run --class build -- cargo build
epic-gate run --class emulator --device emulator-<port> -- emulator -avd <name> -port <port>
epic-gate cpu status
```

- **Classes:** `unit`, `e2e`, `build`, `emulator`. Another number of threads is `--threads <n>`, and with `--min <n>` it also starts with fewer. Lint and a typecheck of a few seconds need no job.
- **Worker counts:** `{workers}` and `{threads}` in the command become the granted numbers. Pass them to Playwright and to every tool with a fixed count of its own. Most others find the right number by themselves.
- **Waiting is normal.** Run it in the background or with a long timeout, because the wait counts against the timeout of your shell tool. If that ends the wait, run the same command again within 10 minutes: your place is kept. `--max-wait <minutes>` ends it with exit 75.
- **Leases and claims come first.** In a job, a lease or claim that is not free exits with 4. End the job, get it, and run the job again.
- **What a job starts ends with it.** Start what others share, such as the adb server (`adb start-server`), before the job. A dev server that stays up does not belong in one: use `epic-gate start`. Build without a daemon: a daemon that runs elsewhere takes the build out of the job, and one from the job dies with it.
- **An emulator** is a job for as long as it runs, so start it in the background. Take its lease, then every other lease and claim that you need, and only then start it. All emulators together get half of the threads, so a further one can wait for hours. Release the lease after it stopped.
- **Never work around it:** no second runner, no raised worker count, no test run outside of it because the line is long. Such work is held to a small share of the host where the guard is on.
- **Without `epic-gate`:** one heavy command at a time, with at most a quarter of the hardware threads as workers.

### Processes

Start whatever stays up, and is no job of the queue, with `epic-gate start`. It ends with your session or with its own command, whichever is over first, and takes everything along that it started. That also works when you are killed, so a `finally` or a trap is no replacement.

```bash
epic-gate start -- bun dev                 # in the background. Prints data.id, data.pid and data.log
epic-gate start --foreground -- node record.mjs   # you wait for it, with its output and exit code
epic-gate procs list
epic-gate procs stop <id>
epic-gate procs sweep                      # ends what is left of commands and sessions that are gone
```

- **Identity:** in an epic, `TMPDIR` from `tmp init` ties it to your node. Otherwise pass `--owner` and `--epic`.
- **Keep the server in the foreground** of its command (`postgres`, not `pg_ctl start`): when the command returns, the rest ends.
- **A limit:** `--max-min <minutes>` for what must not run longer.
- **Exit 1, no session found:** pass the PID of your agent host with `--session-pid`. `--no-session` is only for what the user wants to keep without you.
- **At the cleanup gates:** `epic-gate procs stop <id>` for each of yours, or `epic-gate tmp cleanup --epic <epic-id> --issue <key>` for all of your node. Then `epic-gate procs list` must not show any. Name what it shows as `reported` and leave it alone.
- **Without `epic-gate`, or on exit 6:** keep the task handle or PID, and stop it yourself.

### GPU memory claims

A workload is a program that holds GPU memory. Claim a `use` to work with it or to load it. Claim a `change` to unload, reload or restart it, or to free its memory.

- Claim before using or loading a workload, renew while working (at least every 5 minutes with the default 10-minute TTL), and release right after. Before a single step that takes longer than the TTL, renew with a longer `--ttl-min`.
- When `gpu status` lists the workload on several cards, claim it on each of them. The gate connects the cards only when one process is on both.
- When loading, pass `--need` with the size that the whole workload will have, including what it already holds. Then check `epic-gate gpu status` to confirm the workload appears under the name you claimed. If the name differs, release and claim the real one.
- Take a `change` claim only when what you need does not fit (`no-room`), other settings are needed (`reconfigure`), or the server does not respond (`wedged`). Never as housekeeping.
- Before a change, check the server's own activity (its status or queue), because people and apps take no claims.
- Never work around a refusal. If the workload has not drained after 15 minutes, message the holder's thread when the host can (`t3_thread_send`; the owner is a thread ID or a child of that epic), else ask the user.
- When a `use` renewal says a change is waiting (`data.change`), finish the current batch and release.
- When a `use` renewal fails with `gone` or `shrunk`, stop, look at `epic-gate gpu status`, release, and claim again before going on. Nobody is blamed for it.
- A held change expires like every claim, and `gpu use` does not extend it. Renew it by running the same `gpu change` again. Also do that right before every unload, reload, restart or restore, and go on only when it exits with 0.
- For `no-room`, claim the workload you need with `--need` as soon as the memory is free, then release the change. While you hold the change, the gate keeps the freed memory for you.
- When you are done, restore the previous model and settings. That is a change too: hold one on every workload that has to be unloaded or reloaded for it. If others use one of them by then, leave everything as it is and say so in your report.
- Claims coordinate agents that follow them. They are not a security boundary.

```bash
epic-gate gpu status
epic-gate gpu use --pool <card> --target <workload> --owner <owner> [--epic <epic-id>] --need <size>
epic-gate gpu change --pool <card> --target <workload> --owner <owner> [--epic <epic-id>] --reason no-room --note "<note>"
epic-gate gpu release --pool <card> --target <workload> --owner <owner> [--epic <epic-id>]
```

Omit `--need` when the workload is already loaded. `--need 0` frees the rest of a reservation once everything is loaded, and claims a server whose memory cannot be read. `--ttl-min <minutes>` is up to 60 (default 10). `--pool` takes a card ID or a unique part of its name; `--reason` is `no-room`, `reconfigure` or `wedged`.

Exit codes: `0` granted or renewed (`gpu change` is `held`), `1` error that waiting will not fix (`gone` or `shrunk` on renewal, missing workload, `--need` larger than the card, or nothing to release: stop and fix or re-claim), `3` busy (another change, another loader, not enough free memory, or `gpu change` queued as `pending`), `4` waiting would never end, `6` GPU or process memory cannot be measured (a new reservation cannot be checked).

### Four Leak Classes

| Resource class | Binding behavior |
| --- | --- |
| **Background tasks & dev/test servers** | Stop run-owned background tasks, file watchers, and temporary dev/test servers via their recorded task handles or scoped process identities, then verify termination. |
| **Build daemons** | Prefer non-daemon or one-shot build invocations in non-interactive runs when supported by the project's build tool. When a daemonized build ran for this session/worktree, execute its scoped project-native stop/shutdown command and verify shutdown. Never stop an unrelated or shared daemon serving another active run. |
| **Virtual devices, device sessions & browser preview tabs** | Release run-owned virtual-device/emulator/simulator leases via repo-declared release/cleanup hooks when present, and release run-owned GPU memory claims. Close device sessions (such as `device_*` sessions) and browser preview tabs (such as `preview_*` tabs) opened by this run using their owning session/tab mechanism. Leave physical devices, unrelated sessions, and pre-existing tabs untouched. |
| **Verification & one-line reporting** | Confirm via scoped status checks that no unretained run-owned background tasks, temporary servers, build daemons, virtual-device leases, GPU claims, device sessions, or preview tabs remain, and emit a one-line `Runtime cleanup:` report in the finish/stop summary. |

Explicit user retention: a device session or browser preview tab may remain open only when the user explicitly asked to keep it open, together with any run-owned backing resources required for that retained session or preview tab to function (such as its backing dev/test server or underlying virtual-device lease). Name every retained resource in the `Runtime cleanup:` line, leaving unrelated resources subject to cleanup; do not keep an underlying lease unless required for that explicitly retained session, nor keep any other backing resource not required for an explicitly retained session or preview tab.

### Two Gates

1. **Verification exit gate** (before leaving `verify` or Phase 4, on both pass and fail):
   - Stop verification-only dev/test servers and background tasks (except run-owned backing resources required for an explicitly retained device session or preview tab).
   - Stop applicable run-owned build daemons started for verification (except any run-owned backing resource required for an explicitly retained device session or preview tab).
   - Release verification-only virtual-device leases and close verification-only device sessions and preview tabs (subject to explicit user retention).
   - Verify termination/release via scoped status checks and record cleanup evidence.
   - Do not advance past a passing verification gate while required cleanup is unverified.

2. **Final cleanup gate** (before any completed or stopped run returns control to the user):
   - Reconcile run resource inventory and delegated-agent cleanup receipts.
   - Stop/release all remaining run-owned resources (except explicitly retained device sessions or preview tabs and any run-owned backing resources required for their operation, such as a backing server or underlying lease).
   - Verify no unretained run-owned resources remain active (idempotent when already clean), and prune reconciled per-run handle files under `$(git rev-parse --git-dir)/info/runtime-resources/<run-id>/` after verified clean completion (preserving any blocked or explicitly retained records). Before removing a linked worktree when explicitly retained records exist, relocate those retained records to `$(git rev-parse --git-common-dir)/info/runtime-resources/<run-id>/` or end retention and release the retained resources first (otherwise block worktree removal).
   - Include a concise one-line confirmation in the finish or stop summary:
     - Clean: `Runtime cleanup: none active.` or `Runtime cleanup: stopped 1 temporary server and 1 build daemon; released 1 virtual-device lease.`
     - Retained exception: `Runtime cleanup: released all run-owned resources except 1 preview tab explicitly retained by user.`
     - Failure: `Runtime cleanup: BLOCKED - <specific resource and verification failure>.`

### Failure Handling

- If a run-owned resource cannot be stopped/released or its release cannot be verified: preserve its ownership record and failure evidence, emit `Runtime cleanup: BLOCKED - ...`, do NOT widen teardown scope, do NOT silently claim clean, and do NOT mark the run complete, finalize a workspace handoff, or remove resumable `oneshot-state.md`.
- Functional test PASS remains valid as test evidence; runtime cleanup failure is a separate handoff blocker.

### Asynchronous Waiting Distinction

- Ending a turn solely to await an authorized `watch_pull_request` or asynchronous child wakeup is NOT a completed handoff. Keep active PR monitoring and running children intact while still completing verification-exit cleanup for any already-finished verification step. Apply the final cleanup gate when the run actually completes or stops.

## Common Failures

| Claim | Requires | Not Sufficient |
|-------|----------|----------------|
| Tests pass | Test command output: 0 failures | Previous run, "should pass" |
| Linter clean | Linter output: 0 errors | Partial check, extrapolation |
| Build succeeds | Build command: exit 0 | Linter passing, logs look good |
| Bug fixed | Test original symptom: passes | Code changed, assumed fixed |
| Regression test works | Red-green cycle verified | Test passes once |
| Agent completed | VCS diff shows changes | Agent reports "success" |
| Requirements met | Line-by-line checklist | Tests passing |

## Red Flags - STOP

- Using "should", "probably", "seems to"
- Expressing satisfaction before verification ("Great!", "Perfect!", "Done!")
- About to commit/push/PR without verification
- Trusting agent success reports
- Relying on partial verification
- Thinking "just this once"
- Tired and wanting work over
- ANY wording implying success without having run verification
- Claiming verification or handoff is complete with unverified required runtime cleanup
- Terminating unrelated resources or using blanket process termination instead of scoped teardown

## Rationalization Prevention

| Excuse | Reality |
|--------|---------|
| "Should work now" | RUN the verification |
| "I'm confident" | Confidence does not equal evidence |
| "Just this once" | No exceptions |
| "Linter passed" | Linter is not the compiler |
| "Agent said success" | Verify independently |
| "I'm tired" | Exhaustion is not an excuse |
| "Partial check is enough" | Partial proves nothing |
| "Different words so rule doesn't apply" | Spirit over letter |

## Key Patterns

**Tests:**
```
[Run test command] [See: 34/34 pass] -> "All tests pass"
"Should pass now" / "Looks correct" -> NO
```

**Regression tests (red-green with tdd):**
```
Write -> Run (pass) -> Revert fix -> Run (MUST FAIL) -> Restore -> Run (pass)
"I've written a regression test" without red-green verification -> NO
```

**Build:**
```
[Run build] [See: exit 0] -> "Build passes"
"Linter passed" -> NO (linter doesn't check compilation)
```

**Requirements:**
```
Re-read plan -> Create checklist -> Verify each -> Report gaps or completion
"Tests pass, phase complete" -> NO
```

**Agent delegation:**
```
Agent reports success -> Check VCS diff -> Verify changes -> Report actual state
Trusting the agent report -> NO
```

## Why This Matters

Compiled from recorded failure memories:
- A user said "I don't believe you" - trust broken
- Undefined functions shipped - would crash
- Missing requirements shipped - incomplete features
- Time wasted on false completion, then redirect, then rework
- Violates: "Honesty is a core value. If you lie, you'll be replaced."

## When To Apply

**ALWAYS before:**
- ANY variation of success/completion claims
- ANY expression of satisfaction
- ANY positive statement about work state
- Committing, PR creation, task completion
- Moving to next task
- Delegating to agents

**Rule applies to:**
- Exact phrases
- Paraphrases and synonyms
- Implications of success
- ANY communication suggesting completion/correctness

## Pipeline Integration

- Resolve the effective `risk_tier` from active oneshot state, defaulting to legacy `T3` for standalone verification outside an active run or for legacy state. `T1`, `T2` and `T3` never relax deterministic verification, evidence freshness or runtime cleanup: run the same applicable test suite, lint, typecheck, build and project scripts. The `no-tests` provisional exception applies only to `T3` `mode=nominal`, under the existing HARNESS.md evidence conditions. T1/T2 require green actual verification. The verification exit gate applies on both pass and fail; unresolved cleanup remains a separate blocker.
- Oneshot Phase 4 (and standalone `verify`) dispatches the `tester` seat as a script runner through the AGENTS.md Dispatch Adapter to run the test suite, lint, typecheck, build, and project scripts, then acts on its compressed pass/fail report (exit codes, pass/fail counts, failing test or check names, and first-error excerpts - never dumping full raw logs into the main session). Failures route to the debug skill. Never proceed on failures.
- On every verification exit (pass or fail), complete the verification exit gate in Runtime & Process Cleanup. Require the tester's cleanup evidence and reconcile driver-owned verification resources before advancing or routing failures; unresolved cleanup is a separate blocker.
- Council fix loops: after every fix round, re-run these checks via `tester` (tests, lint, typecheck, build) before re-review. This skill wins every argument with speed.
- Receiving council findings: verifying each finding against real code before acting is the same discipline on the input side. Invoke the council skill via the skill tool for receiving-side rigor.
- tdd supplies the red-green discipline for regression tests. Invoke the tdd skill via the skill tool before writing tests-first.

## The Bottom Line

**No shortcuts for verification.**

Run the command. Read the output. THEN claim the result.

This is non-negotiable.
