# Plan: chat, voice and AI settings in Kaiba (#139)

auto-approve: true

Spec: `docs/specs/2027-01-01-kaiba-chat-design.md`. Task A (server) is committed before Task B (client) starts. `kit/` is `kaiba/node_modules/@pelen/kit/dist/`, and `UI` is `kit/ui/index.jsx`. No new package. Never the character U+2014. No test, fixture or manual check starts a real run.

Off limits, because #140 changes them: `src/client/inspector/**`, `lib/sessions.ts`, `canvas/CanvasView.tsx`, `sequence/SequenceView.tsx`, and the canvas, sequence and session e2e files. Keep the edits of `server/{app,main}.ts` tight.

## Corrections to the spec

| # | Change | Why |
| --- | --- | --- |
| C1 | The transcription takes raw `audio/*` only (client `mode: "raw"`) | Multipart is a CORS-simple type |
| C2 | One 0600 file per run with PID and start time. New state `ended`: it finished while Kaiba was down | The limit of 3 must survive a restart |
| C3 | A goal has no `\p{Cf}`, lone surrogate, U+2028/2029, or `\p{Cc}` other than newline and tab | Hidden characters hide text on the card |
| C4 | The repo is resolved again at the click. Another folder gives 409 | It can change after the proposal |
| C5 | At the limit the answer is 429 and the action stays pending | The card should not be used up |
| C6 | `GET /api/ai/actions/:id` and `POST .../dismiss` | The card needs its state after a reload |
| C7 | An own small voice card. Default mode is `provider`; browser speech is an explicit choice with a privacy sentence | The card of the kit always offers local models (UI:19702), and browser speech sends audio to the vendor |
| C8 | All four keyed providers are always registered, with router `env: {}` | The kit reads the generic variables by default, and a router without providers throws |
| C9 | `timeoutMs: 180_000`, `maxToolSteps: 8` | The defaults are 30 s and 5 |
| C10 | `OOMPolicy=continue` beside `KillMode=process` | A run that is out of memory must not stop Kaiba |
| C11 | Offsets and container queries for launcher, inspector and header | See B4 |
| C12 | `principalOf` is injectable. Production always returns one principal | Parallel browser tests must not share conversations |

## Facts of the kit

- Chat routes: `kit/server/features/chat.js:156-260` (`POST /chat` also needs `x-pelen-chat: 1`). Settings: `kit/server/features/settings.js:187-267`, JSON up to 16 KiB, DELETE without a body (UI:25092). The origin guard works behind Tailscale Serve (`kit/ai/origin-guard.js:190-278`): keep `csrf` at its default.
- The model gets only `customResult.data` (`kit/chat/server/tool-loop.js:403-424`), and later turns are built from content and tool calls, never from `displayParts` (`router-adapter.js:40-112`). So: always pass an explicit `summary`, and never put the ID in `data` or `summary`.
- Live events pass the transport (UI:9285-9306), a restore uses `loadSession` (UI:9438). So only a transport wrapper moves the page, never a renderer.
- Unknown body fields are dropped (`handler.js:41-86`), so the address of the page goes in the header `x-kaiba-page` (`sseTransport({ headers })`, `kit/chat/transports/sse.js:127-135`). `system(ctx)` runs on every turn (`chat-engine.js:421-427`).
- An explicit `env` is authoritative (`kit/ai/env.js:117-121`). `lmstudio` always counts as configured. `openCodeAuthFile` needs the path, as its default ignores XDG. Only OpenAI and Gemini transcribe. Chat follows the settings only with the same router instance (`chat.js:121-134`).
- The default microphone of VAD uses a `blob:` worklet (UI:14960-14983), which the CSP blocks. Vite inlines small assets as `data:`, which it also blocks. `chat.send` does nothing while busy (UI:9321).
- `claude -p` runs a slash command of a skill from stdin, also with several lines of arguments (checked with a test skill).

## Task A: server

| Write | Body | Limit |
| --- | --- | --- |
| POST `/api/chat` | json | 64 KiB |
| POST `/api/chat/transcribe` | audio | 10 MiB |
| PUT `/api/ai/settings`, `/ladder`, `/voice` below it | json | 64 KiB |
| POST, PUT `/api/ai/settings/models` | json | 64 KiB |
| DELETE `/api/ai/settings`, `/api/ai/settings/voice` | none | 0 |
| POST `/api/ai/actions/<32 hex>/confirm`, `/dismiss` | json `{}` | 64 KiB |

Deleting or renaming conversations and capability ladders stay 405.

**A1 `src/shared/ai.ts`.** `OPEN_PART = "kaiba.open"`, `ACTION_PART = "kaiba.action"`, `PAGE_HEADER`, `RunKind = "kaiba" | "oneshot"`, `OpenPart { address, label }`, `ActionState = "pending" | "starting" | "running" | "finished" | "failed" | "ended" | "dismissed" | "expired"`, `ActionView { id, kind, repo, folder, goal, state, expiresAt, sessionId?, error? }`.

**A2 `security.ts`, `config.ts`, `main.ts`, unit.** `AllowedWrite` gets `body` and `maxBytes`. Order: path and method 405, type 415, `Transfer-Encoding` 411, `Content-Length` over the limit 413. `operatorAccess(headers, operators): "ok" | 401 | 403` is shared with the AI routes. `microphone=(self)`, CSP unchanged. `Config.ai: { keys, openCodeAuthPath?, lmstudioModel? }`; the keys are deleted from `config.env`. `maxRequestBodySize` becomes 10 MiB, and every other write keeps its limit even without `Content-Length`. Unit: `KillMode=process`, `OOMPolicy=continue`.

**A3 `server/ai/settings-store.ts`.** Override, voice, ladder (compare-and-set by revision) and disabled models in `ai-settings.json` beside the database. Synchronous read, change, 0600 temp file, rename. No symlink. Only known fields. A broken file gives the defaults and one warning without its content. `:memory:` stays in memory.

**A4 `server/ai/{goal,repos,runs,actions}.ts`.** `checkGoal`, `resolveRepo` (a repo of `db.listEpics()`, the first checkout of its `source_dir`, and `origin` equal to the repo), `createClaudeStarter(env): RunStarter`, `createActionStore`. Confirm: unknown 404, not pending or expired 409, limit 429, then `starting` is set before the first `await`, then the repo is resolved again, then the start. Starter: absolute path of `claude`, `-p --permission-prompts none --session-id <uuid>`, no shell, `detached`, stderr to `runs/<id>.err`, stdin `/<kind> <goal>`, a blank line and the instruction to work in a new worktree and never in this checkout. Records `runs/<id>.json` with PID and start time; a reused PID is not trusted. At most 100 pending and 50 finished, deleted by exact path.

**A5 `server/ai/{tools,page,prompt}.ts`.** The tools of the spec. Arguments are checked by hand. Read tools return `{ untrusted_data }` with every string redacted, at most 50 items, 500 characters per string and 24,000 per result, and say what was cut. `validatePage` rebuilds the address from `parseRoute` and known IDs and never echoes the header.

**A6 `server/ai/index.ts` and the mounts.** `createKaibaAi({ config, db, sessions, getWorld, system, router?, starter?, principalOf?, now?, maxRuns? }): { fetch, actions }`. `KaibaAppOptions.ai` is optional. Mount before `app.all("/api/*")`, pass `c.req.raw` itself, and switch off the idle timeout for a turn. `authorize` uses `operatorAccess`. Logs have the error code and a redacted message only. Default models: `claude-sonnet-5-6`, `gpt-6.2-sol`, `gemini-4-hydrogen`, `glm-5.4`.

**A7 tests** (`tests/server/ai/**`, `security.test.ts`, `api.test.ts`, with `@pelen/kit/testing`):
- Access: every AI route without access, reads too; direct loopback and a listed login; foreign Origin; multipart, text, chunked and too large bodies; body on DELETE; 405 for the rest; headers.
- Keys: generic variables are ignored; a canary key is in no response, log or error and in no child environment; the OpenCode login only when switched on.
- Settings: survive a restart in a 0600 file without keys; stale revision; broken file; symlink.
- Tools: the ID reaches the model in no request (same turn, next turn, after a load); secrets redacted in every read tool; injected instructions start nothing; only addresses of `parseRoute`; bad page headers.
- Actions: two clicks at once start one run; 404, 409, 429; runs from before a restart count; reused PID; changed checkout; unknown repo, no checkout, other remote; bad goals; `$(touch x); --help` only on stdin of a fake `claude`; a failed start stays used, with a redacted error.
- Stream on a real `Bun.serve`: a disconnect ends the turn; a silent turn stays open for more than 10 seconds.

## Task B: client

**B1 `lib/route.ts`, `App.tsx`.** `settings` route, Settings tab, title, and one `ChatHost` above the page switch. Chat and settings load lazily.

**B2 `src/client/chat/**`.**
- `access.ts`: `loading | ready | setup | no-access | error` from `GET /api/ai/settings`. The composer is on only when ready.
- `transport.ts`: sends the page, and opens a live `kaiba.open` address once after `parseRoute`.
- `cards.tsx`: the open card is a link. The action card shows kind, repo, folder and the whole goal as plain text with its length, with Start and Dismiss. It reads its state on mount, polls every 3 s only while starting or running, and shows 404, 409 and 429 in the card.
- The latest conversation comes back after a reload. New chat resets.
- `voice.ts` and `vad-worklet.js` (`?url&no-inline`): push-to-talk adds text to the composer. VAD is off by default, and sends after 1.2 s without new speech when the chat is idle, else the text goes to the composer. Local mode is off through a stub engine.
- Check first that the optional import of `onnxruntime-web` (UI:13473) builds. If not, stop and report.

**B3 `src/client/settings/**`.** `AiSettingsPanel` for chat and transcription, the access notices, and `VoiceCard`.

**B4 `styles.css`.** The launcher stays clear of the zoom buttons (bottom right of the canvas), the jobs panel, the inspector and the bottom bar. The header uses container queries, so six tabs fit beside an open chat. Six items fit at 320 px.

**B5 `e2e/fixture-server.ts`.** `createKaibaAi` with a scripted router, a starter that never spawns, and `principalOf` from a test header.

**B6 tests.** Unit: route, access, transport, transcript queue. `chat.e2e.ts`: conversation over pages and a reload; live move once; whole goal and one start on a double click; markup in a goal as text; no external image; dismiss, expiry, limit; stop; setup and no access; push-to-talk; worklet from `/assets` under the CSP; no control covered at 320, 390, 1280 and 1600 px. `settings.e2e.ts`: save and reset; no key; no local mode. `smoke.e2e.ts`: six tabs.

**B7 `README.md`.** Keys and the env file, `KAIBA_OPERATORS`, what a run does and may do, where settings are kept, what goes to the model provider, browser speech, and the limits: processes of the same user can read the environment of Kaiba and count as direct requests.

Every task: `cd kaiba && bun run typecheck && bun test && bun run build`; B also `bun run verify:e2e --workers=2`.
