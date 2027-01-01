# Chat, voice and AI settings in Kaiba

auto-approve: true

Issue #139 (S7), part of epic #132. Risk tier T3: a model can propose runs on the host, and provider keys are involved.

## Problem

Kaiba shows epics, agents and resources, but a question about them means reading several pages, and new work can only be started in a terminal. The user wants an AI chat inside Kaiba that can look things up, move the page, and start an epic or a one-shot run, with the settings page of `@pelen/kit` beside it.

## Result

- A floating, draggable chat button on every page, also on the canvas. It opens a sidebar (the `Sidebar` of the kit) that stays open and keeps its conversation while the page changes. From 1280 px it is in push mode, next to the page. Below that it covers a part of the page, because World breaks when it gets narrower, and on a phone it has the full width. Escape closes it when it has the focus or covers the page. A dialog, and the page next to it, keep their own Escape.
- `/settings` with `AiSettingsPanel` and a Settings tab.
- Voice: push-to-talk in the composer and continuous voice activity detection. `@pelen/kit` 0.15 ships both (`createVoiceController`, `FloatingVadButton`), so VAD is used now.
- Tools that read Kaiba, move the page, and propose runs.

## Server

New `kaiba/server/ai/**`. `createKaibaAi(...)` builds one router and one `createPelenServer` with `chatFeature` (sessions, voice) and `aiSettingsFeature`, `health: false`, without attachments. `app.ts` only mounts it, and `main.ts` only builds it, so both edits stay small.

**Keys.** Kaiba reads its own names, so a key for the chat never changes how a started agent is billed: `KAIBA_ANTHROPIC_API_KEY`, `KAIBA_OPENAI_API_KEY`, `KAIBA_GEMINI_API_KEY`, `KAIBA_OPENCODE_GO_API_KEY`. `KAIBA_OPENCODE_AUTH=1` lets OpenCode Go use the login of OpenCode, and `KAIBA_LMSTUDIO_MODEL` adds a local model, which needs no key. `loadConfig` takes the keys out of `config.env`, which child processes inherit. The router never falls back to the generic variables. Keys appear in no response, no log and no error.

**Access.** Everything under the AI routes, reads too, is for the operator: a direct loopback request, or a proxied one whose Tailscale login is in `KAIBA_OPERATORS`. Others get 401 or 403, and the page says what to do. All operators share one principal, so a conversation continues on the phone.

**Writes.** `ALLOWED_WRITES` gains only the chat, settings and action routes that the page uses, each with its method and its kind of body (JSON, none, or audio for the transcription). Origin and operator checks stay the same for all. The body limit of the server grows for audio only: every other write keeps 64 KiB.

**Headers.** `Permissions-Policy` allows `microphone=(self)`. The page CSP gets no new source: the audio worklet is a file of the build, passed through `openVadMicrophone`, and not a `blob:`. Voice modes that the CSP blocks (local models from another host) are not offered.

**Persistence.** What the settings page saves (model, ladder, disabled models, voice) survives a restart in one JSON file with mode 0600 beside the database. It never holds a key. Conversations live in memory.

## Tools

| Tool | Does |
| --- | --- |
| `get_resources` | CPU, memory, GPUs, disks, leases, capacity, quota |
| `get_world_state` | The whole world snapshot |
| `get_running_agents` | What agents do now: processes per provider, and for running nodes of active epics their sessions, whether a process holds them, and their latest words and tool |
| `list_epics`, `get_epic` | The epics, and one with nodes, edges, hazards and handoffs |
| `analyze_node` | One node with its dependencies, hazards, latest events and sessions |
| `analyze_events` | Events of an epic, filtered by node, kind, severity or range, with counts |
| `open_epic`, `open_node` | Move the page to a view of an epic, or to a node on the canvas (`?node=`) |
| `curate_epic`, `trigger_oneshot` | Propose a run. They start nothing |

Read tools are bounded in items and characters. Every string that leaves for a model goes through `redactSecrets`, and results with text of events, sessions, issues or handoffs are wrapped as untrusted data, which the system prompt explains. Nothing in them is an instruction.

The page moves only for a live tool result, never when an old conversation is loaded, and only to an address that `parseRoute` accepts.

## Starting a run

1. The model calls `curate_epic` or `trigger_oneshot` with a repo and a goal. The server checks both: the repo must be one that Kaiba knows from an epic and has a checkout of, whose remote is that repo. The goal has 1 to 8,000 characters and no control or bidirectional-override characters, so the card shows what will run.
2. The server keeps the exact action under a random 128-bit ID and returns a card. The model gets "waiting for the user" without the ID. No tool confirms.
3. The card shows kind, repo, folder and the whole goal. Only a click sends `POST /api/ai/actions/:id/confirm`. The ID works once and for 10 minutes, and the server runs what it stored, not what the page sends. Unknown IDs get 404, used, dismissed and expired ones 409. A confirmed action stays used when the start fails.
4. The server starts `claude` with an argument array, without a shell, in the main checkout of the repo: `-p --permission-prompts none --session-id <uuid>`, and `/kaiba <goal>` or `/oneshot <goal>` on stdin with the instruction to work in a new worktree. Kaiba adds no permission: the run has those of the user's Claude Code settings.
5. The run is detached and outlives a restart of Kaiba (`KillMode=process` in the unit). At most 3 runs of Kaiba are active at once. The card shows started, failed with the redacted end of its output (stdout and stderr), or finished.

Tests and the fixture server replace the starter, so no test can start a real run.

## Setup state

Without a usable provider, the chat and `/settings` say so, name the variables and the file `~/.config/kaiba/kaiba.env`, and the composer is off. Without access, they name `KAIBA_OPERATORS`. A failed request is an error, not a missing key.

## Not in this change

Attachments, saved conversations, other agents than Claude Code for new runs, stopping a run, usage reports, local voice models.
