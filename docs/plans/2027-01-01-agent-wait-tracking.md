# Plan: agent wait tracking (#156)

Spec: `docs/specs/2027-01-01-agent-wait-tracking-design.md`. Contract: `kaiba/src/shared/waits.ts`.
Every task: failing tests first, then the code. Tests never start a real agent CLI and never read the
home folder: temp roots, an injected `run`, an injected clock.

## Task 1: server and shared code

Files: `server/waits/{log,derive,message,tracker}.ts` (new), `server/{db,app,main,config,security}.ts`,
`server/sessions/{service,delivery}.ts`, `src/shared/{epic-list,jobs or activity}.ts`,
`tests/server/**`, `tests/shared/**`, base fields in `e2e/fixture-server.ts`.

1. `isActive` moves from `client/canvas/jobs.ts` to shared code, re-exported where it was.
2. `log.ts`: an incremental reducer over the events of one epic: per node what it waits for and since
   which event. It starts over when the history was rewritten.
3. `derive.ts`: pure. Node states, log, readings and clock in, `NodeWait[]` out, with the table, the
   activity rules and the levels of the spec.
4. `db.ts`: `wait_messages` with a unique key of epic, node and wait. Claim before sending. Open
   messages become failed at the start.
5. `SessionService`: the activity of the strong matches without the cost of `list`, the last entry of a
   session, and sending with a `wanted` check. `DeliveryQueue` asks it right before a message is sent.
6. `tracker.ts`: readings, changes, manual and automatic messages.
7. Config, routes, `ALLOWED_WRITES`, wiring in `main.ts` in a few lines each, as #139 edits them too.

## Task 2: page

Files: `src/client/{canvas,alerts,inspector,lib,dashboard,world}/**`, `src/client/replay/{loader,epic-data}.ts`
(only to hand on `waits` and `wait_messages`), `tests/client/**`.

1. Stream message, loader and query of the waits. None in a replay.
2. Card badge, live jobs, inspector strip with the message, alerts, `epicAttention`.
3. Temp space limits.

## Task 3: browser tests

`e2e/waits.e2e.ts` and one case in `e2e/live-stack.e2e.ts` with the real server, a fixture session and a
fake CLI: a stuck wait, the message, and that a second one is refused.
