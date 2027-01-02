<p align="center">
  <img src="docs/assets/logo.svg" alt="Kaiba logo" width="112" height="112">
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/wordmark-dark.svg">
    <img src="docs/assets/wordmark-light.svg" alt="Kaiba" height="44">
  </picture>
</h1>

<p align="center">
  <strong>Cybernetic SDLC Harness and Mission Control</strong><br>
  From one request to a tested, reviewed pull request, or a whole epic of them.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <a href="#1-install-the-harness"><img src="https://img.shields.io/badge/bash-3.2%2B-4EAA25" alt="Bash 3.2 or newer"></a>
  <a href="contracts/epic/v1/README.md"><img src="https://img.shields.io/badge/epic%20contract-v1-8A63D2" alt="Epic contract: v1"></a>
</p>

Kaiba is two things in one repository:

- **The harness:** skills and agent roles for your coding agent. Say "use oneshot" to turn a request into a tested, reviewed pull request, or "use Kaiba" to run a whole epic of them in parallel. By default, you approve the design, approve the implementation plan, and decide whether to merge. Between those decisions, the agent delegates the work and tracks each fix through verification.
- **[Mission control](#kaiba-mission-control):** an optional web app that shows your epics while they run. With a key for a model, you can also [ask it about them](#chat) and let it start new work, which you confirm first.

## Get started

1. [Install the harness](#1-install-the-harness)
2. [Start mission control](#2-start-mission-control-optional) (optional)
3. [Paste a prompt into your coding agent](#3-paste-a-prompt)

### 1. Install the harness

```bash
git clone https://github.com/DennisLoska/kaiba.git
cd kaiba
./install.sh --target all
./install.sh --target all --verify
```

This installs for every supported host. To install for only one, use its row instead:

| Host | Install | Verify |
| --- | --- | --- |
| T3 Code | `./install.sh --target all` | `./install.sh --target all --verify` |
| Standalone OpenCode | `./install.sh --target opencode --profile opencode-go` | `./install.sh --target opencode --verify` |
| Standalone Codex | `./install.sh --target codex --profile codex` | `./install.sh --target codex --verify` |
| Standalone Claude Code | `./install.sh --target claude --profile claude` | `./install.sh --target claude --verify` |
| Standalone Antigravity | `./install.sh --target antigravity --profile antigravity` | `./install.sh --target antigravity --verify` |

Use Bash 3.2 or newer. OpenCode registration also uses Python 3.

`--target` selects where files install. All six shipped profiles and every `--providers` selection share the same model-routing policy and record your preferred provider connections (fallback availability depends on connected providers); pass `--profile-file` for custom routing. [Profiles](providers/) · [Skill and model routing](docs/skill-model-routing.md)

To refresh an existing installation, repeat its install command with `--force`. The installer registers harness instructions automatically for every host. For OpenCode, it creates `opencode.json` or updates an existing `opencode.json` / `opencode.jsonc` in the target root to add missing `HARNESS.md` and `PROVIDERS.md` entries while preserving your settings and comments; malformed, non-regular, or symlinked configs are left untouched with a warning. For Claude Code, it sets a five-minute prompt cache when creating `settings.json` and prints a hint if an existing file needs an update.

### 2. Start mission control (optional)

Follow your epics live in the browser. This needs [Bun](https://bun.sh) 1.3 or newer. The app is in the `kaiba` folder of this repository. From the root of the repository:

```bash
cd kaiba && bun install && bun run build && bun run start
```

Then open <http://127.0.0.1:3030>. To keep it running in the background instead, install it as a systemd user service:

```bash
# With Tailscale running: also offers it to your own tailnet over HTTPS
./kaiba/scripts/deploy-local.sh

# Without Tailscale: only on this machine
KAIBA_TAILNET_HOST= KAIBA_TAILNET_IP= ./kaiba/scripts/deploy-local.sh
```

To add the chat, put a key for a model into `~/.config/kaiba/kaiba.env`. [Chat](#chat) explains how.

Without mission control, epics run just the same. Their history stays on disk, so you can start it later and replay them.

### 3. Paste a prompt

Open your own project in your coding agent, copy a prompt, and replace the example details.

**One feature, one pull request** with the [`oneshot`](skills/oneshot/SKILL.md) skill:

```text
Use oneshot to add CSV export to the reports page.

- Export exactly the rows on screen: keep the active filters, the sort order and the visible columns.
- Stream large reports. Never load a whole report into memory.
- Test empty reports, and values with commas, quotes and line breaks.

Leave the pull request open when it is green and reviewed. Do not merge or deploy.
```

**A whole epic, end to end** with the [`kaiba`](skills/kaiba/SKILL.md) skill:

```text
Use Kaiba to make our to-do app work offline first. Run the epic end to end.

Goal
- Every screen reads from and writes to a local database. A sync engine sends the changes in the
  background and resolves conflicts.
- It is done when the app is fully usable without a network, edits from two devices merge without
  losing data, and all existing tests still pass.

Plan
- Measure first: number and runtime of the tests, bundle size, and time until the first list shows.
- Send read-only scouts through storage, API, user interface, authentication and CI.
- Plan the issues as a wave DAG. Two issues in the same wave never own the same files:
  wave 0 for contracts, schema and migrations, wave 1 for the local store, the sync engine and the
  offline states of the interface, wave 2 for integration and rollout.

Execution
- Give every issue its own isolated worktree and thread, with at most 2 pull requests.
- Write a failing test before every behavior change, and verify the exact commit that was pushed.
- Have the council review every pull request once CI is green, for at most 3 rounds. Move valid
  findings that do not block to the backlog.
- Continue until everything under "Goal" is proven, or report a blocker with its evidence.

Finish
- You may merge the pull requests, one at a time and in dependency order, once they are green and
  reviewed.
- You may deploy to staging. Then verify the running app there: go offline, edit on two devices,
  reconnect, and compare.
- Do not deploy to production, and do not publish a release.
- Close with an executive summary: numbers before and after, merged pull requests, and the backlog.

auto-approve: true
```

You decide how far it goes. To review everything yourself, replace the first three points under "Finish" with this one:

```text
- Leave every pull request open. Do not merge, release or deploy. Tell me the order to merge them in.
```

**Pull requests that already exist** with the [`babysit`](skills/babysit/SKILL.md) skill:

```text
Babysit https://github.com/example/app/pull/42 until it is merged.

- Fix failing checks and valid review findings on its branch. Never skip or weaken a test for that.
- Update the branch when it conflicts with the default branch or is behind it.
- Merge it once all required checks pass and no blocking finding is open. Do not release or deploy.
- If you cannot continue, tell me what blocks it and show the evidence.
```

`auto-approve: true` skips the approval pauses. It never authorizes a merge, a release or a deployment: say so in the prompt, as above. Without that, the pull requests stay open.

## Use it in a project

The diagram below illustrates the full T3 critical review loop. Lower risk tiers retain the same verification and handoff gates with fewer review dispatches.

![From spec and plan through tests, cleanup, PR, and council review. Accepted fixes repeat verification. The run ends with a branch decision and runtime cleanup before handoff.](docs/assets/architecture.svg)

1. **Shape and plan.** The agent writes a spec and breaks it into tasks, using inline or delegated drafts according to the effective risk tier. You approve each before implementation starts.
2. **Implement and verify.** For a behavior change, a tester first demonstrates the failure. An implementer makes the test pass (while 1-2 file mechanical, CSS, copy, config, or rename edits needing no test run route to `patch`). Task review runs at wave/milestone checkpoints (every 2-4 cohesive tasks or at vertical-slice/UI/stateful/contract boundaries): skipped in T1, merged spec and quality review in T2, or separate spec and quality reviews plus final review in T3. The agent runs the project checks and opens a PR.
3. **Review and finish.** After CI and bot feedback, council reviewers inspect the branch: one available reviewer in T1, or all available seats in T2 and T3. When any reviewer votes FAIL or a blocking (red) finding survives the driver's severity check, their captain decides which findings need fixes, which belong in the backlog, and which to reject; only blocking in-scope defects are accepted for fixing (deferring or rejecting gold-plating and scope creep). When every reviewer passes with no blocking finding, the captain ruling is skipped (unless a previously accepted unresolved finding is re-raised) and valid non-blocking (yellow) findings go straight to the backlog. T1 and T2 use one red-only round; accepted reds or unresolved FAIL votes escalate to T3, which caps at three rounds by default (and up to an absolute maximum of five rounds only under explicit exceptional circumstances such as a critical unresolved correctness, security, or data-loss bug). Accepted fixes go through verification and fresh review of the new HEAD. Before merging, the harness checks that the reviewed and verified commit still matches the PR head.

4. **Clean up before handoff.** Each verification pass releases its temporary resources whether checks pass or fail. Local CI does the same before yielding to the PR watcher. On finish or abort, the harness uses project cleanup hooks where available to stop servers, tasks, and build daemons it started, release its device leases, and close device sessions and preview tabs it opened. Sessions and tabs you explicitly ask to keep stay open. It reports the outcome in one line and keeps the run state if cleanup blocks handoff.

On this repository’s PR #45, two reviewers confirmed three fixes in round two. All nine local suites passed, and the harness checked the commit again before merging. [PR #45](https://github.com/DennisLoska/kaiba/pull/45)

Add `auto-approve: true` to the initial request to skip the three approval pauses. The default then is to leave the PR open. Use `[confidential]` to exclude routes marked as training. After an interruption, rerun `oneshot` in the same worktree to resume.

If a model is unavailable, the harness tries eligible routes from the profile. It stops if a required worker has no route left. The council can proceed with one reviewer. If none are available, it records why review was skipped and requires checks to pass before merge.

## Intake sizing and Epic Mode

Before entering Phase 1, `oneshot` autonomously sizes each request into one of three tracks:

- **`tiny`:** 1-2 file non-critical tweaks (config edits, icon/asset copies, typo fixes, trivial renames). Fast-tracks on a feature branch through `patch` or direct implementation, verification, PR/CI, and land, skipping full spec/plan/council ceremony. Critical risk surfaces never fast-track as `tiny`, and growing scope upgrades monotonically to `single-pr`.
- **`single-pr`:** cohesive features, bugfixes, or refactors landing in one PR through Phases 1-7 with Risk Tiers.
- **`epic`:** multi-surface or multi-PR work entering **Epic Mode**. The main thread acts as coordinator, decomposes work into non-overlapping child workstreams, optionally tracks parent/child tickets via the configured issue tracker, launches isolated worktree child threads sized individually (lightweight direct execution for tiny/scoped children, full `oneshot` only for complex or `T3` children), serializes merges to the default branch one PR at a time in dependency order, and runs final integrated verification before closing the epic. `oneshot` hands this work to `kaiba`, and falls back to a short built-in procedure when that skill is not installed.

## Epics

| Part | What it does |
| --- | --- |
| [`kaiba`](skills/kaiba/SKILL.md) | Runs a multi-PR epic from charter to closeout: baselines, discovery scouts, a plan in waves, parallel child threads, serialized merges, release, deployment, acceptance, and an executive summary |
| [`babysit`](skills/babysit/SKILL.md) | Watches PRs, CI and threads until every exit condition is met. Checks RAM, load, `/tmp` and Postgres before adding work, and recovers stalled threads. Works on any PR, without an epic |
| `bin/epic-gate` | Records an epic's events and hazards, and checks each boundary: before council, before merge, at handoff, and at closeout. Also manages shared-resource leases and GPU memory claims, in turn, and refuses a request that would make agents wait for each other forever. Its queue starts tests, builds and emulators only when the host has CPU threads for them. Ends what a command leaves behind |
| [Mission control](#kaiba-mission-control) | A web app that shows epics from those files while they run: a list of all epics, an interactive graph, a replayable sequence, the executive summary, and a chat about all of it |

Each child thread chooses its own method, full `oneshot` or individual roles, and opens at most two PRs. Only the coordinator merges, and only with your authorization. Both skills fall back to plain shell checks when `epic-gate` is not installed.

A GPU memory claim says that an agent is using what a program has loaded on a graphics card. Many agents can use it at once. Unloading or restarting it needs a claim of its own, which waits until nobody uses it any more. The memory is measured per program. Claims coordinate agents that cooperate and are not a security boundary: they do not stop a program that never asks.

**CPU queue.** `epic-gate run --class <unit|e2e|build|emulator> -- <command>` waits until enough hardware threads are free, runs the command, and frees them however it ends. The queue gives out three quarters of the threads of the host, first in, first out. On Linux with systemd, the kernel also holds each job to what it got, without root. `epic-gate cpu status` and the World page show who runs and who waits, and `epic-gate cpu set --reserve <n>` changes the share. `epic-gate cpu set --browser-workers <n>` is an optional limit for all browser tests of the host together.

Work that never asks the queue is held by the guard, which is off until you turn it on. It limits all agent sessions of T3 Code together to the threads that the queue does not give out:

```bash
epic-gate cpu guard on --dry-run   # shows the files for your systemd user manager
epic-gate cpu guard on             # `epic-gate cpu guard off` removes them
```

The guard also slows down an emulator or a test run that an agent starts on its own, and running sessions get it at once. [What it does not cover](docs/specs/2027-01-01-cpu-queue-design.md#work-that-skips-the-queue), such as an agent in a plain terminal, and why.

**Process cleanup.** `epic-gate start -- <command>` runs a dev server, or a script that drives a browser, and ends it with everything that it started as soon as the command or the agent session is gone, however that happened. On Linux with systemd, each command gets a scope of its own, and a browser that leaves it is still known by a mark that it inherits. Only what provably belongs to a command is ever ended, never by name or age. Kaiba sweeps once a minute for what is left over, and the World page shows what was ended and what is only reported. With `KAIBA_SWEEP=dry-run`, these sweeps only report. The watcher next to each command still ends its own. [How it works](docs/specs/2027-01-01-process-cleanup-design.md).

```bash
epic-gate start -- bun dev          # prints its ID, PID and log
epic-gate procs list                # what runs, and what is left over
epic-gate procs stop <id>
epic-gate procs sweep --dry-run     # without Kaiba, run it yourself. Without --dry-run, it ends what is left over
```

Copy a prompt for either one from [Get started](#3-paste-a-prompt). The files, commands and API are specified in the [epic contract](contracts/epic/v1/README.md).

## Kaiba mission control

The web app for epics. It follows the files that `epic-gate` writes and updates every open page by itself, and it never writes to an epic. Three things in it can cause changes, each only when you ask for it or turn it on: a message that you send to the session of an agent, a run that you start from the [chat](#chat), and the autopilot, which is off by default. Once you turn it on in the settings, it helps agents that stand still by itself, with a message, an answer or another model.

<p align="center">
  <a href="docs/assets/kaiba-graph-dark.png">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/assets/kaiba-graph-dark.png">
      <img src="docs/assets/kaiba-graph-light.png" alt="The Kaiba page during a replay: the list of epics at the left, the graph of one epic in which issue 44 has an open hazard after its first council round, and the settings with the replay and the layout at the right" width="860">
    </picture>
  </a>
</p>

The header has three pages:

| Page | What it shows |
| --- | --- |
| **Kaiba** | One epic, as a graph or as a chat. This is the page that opens first, with the epic of your last visit |
| [**Epics**](docs/assets/kaiba-epics.png) | Every live, closed and imported epic in one list. Those in progress come first, with the ones that need attention at the top, each with the reason. The done ones are in a group at the end. Each row has the progress in percent and a button to the orchestrator. Open it for its nodes, pull requests and views |
| [**World**](docs/assets/kaiba-world.png) | What the host shares: who holds which lease and for how long, who waits for whom, leased capacity, running emulators, measured GPU memory and claims, temp space, Postgres, the quota of every model pool, and running agents. Below it the hardware, live: CPU, memory, every GPU and storage. On a desktop screen, all of it fits with little or no scrolling |

The Kaiba page has a list of all epics at its left. Those in progress are at the top, the done ones are folded, and each epic has its own color everywhere. You can resize or hide the list. The switch at the top changes the view of the epic, and **Sequence** and **Summary** are in the menu next to it:

| View | What it shows |
| --- | --- |
| [**Graph**](docs/assets/kaiba-graph-dark.png) | The phases, waves and issues of an epic, from left to right or from top to bottom. Drag it, or click a node to see its details and to chat with its agent. The tabs at the right open the state of this computer, live jobs, alerts, and the settings with the filters and the replay from the first event |
| [**Chat**](docs/assets/kaiba-chat.png) | The assistant with your earlier conversations, and the agents of the epic with their roles: the orchestrator first, then those that need you. The state of this computer is on a card at the **World** button |
| [**Sequence**](docs/assets/kaiba-sequence.png) | Who did what and when, from top to bottom, with search and filters |
| [**Summary**](docs/assets/kaiba-summary.png) | The result: key figures, before and after, merged pull requests, health checks and screenshots |

The rest of the header is the same on every page. A dot tells whether the page is live, and wide screens also get CPU, memory and GPU. The page updates by itself. The refresh button next to the dot reads GitHub, T3 Code and the files again at once. The gear opens the **Settings**: the models of the chat, how to speak to it, and the autopilot.

<p align="center">
  <a href="docs/assets/kaiba-epics.png"><img src="docs/assets/kaiba-epics.png" alt="The Epics page: a closed epic at 100%, open, with its nodes, pull requests, links to its views and the button to its orchestrator" width="426"></a>
  <a href="docs/assets/kaiba-chat.png"><img src="docs/assets/kaiba-chat.png" alt="The chat view: the assistant and the agents of the epic at the left, and the session of the implementer of an issue" width="426"></a>
</p>

<p align="center">
  <a href="docs/assets/kaiba-world.png"><img src="docs/assets/kaiba-world.png" alt="The World page: two agents that wait for each other and what to release, then running agents, GPU memory, leases, capacity, shared services and model quota, and the CPU, memory, GPUs and storage of the host" width="860"></a>
</p>

<p align="center">
  <a href="docs/assets/kaiba-sequence.png"><img src="docs/assets/kaiba-sequence.png" alt="The sequence diagram: events of the charter and discovery phases between twelve actors" width="426"></a>
  <a href="docs/assets/kaiba-summary.png"><img src="docs/assets/kaiba-summary.png" alt="The executive summary: status, key figures and the change of three metrics" width="426"></a>
</p>

All pictures show the synthetic epic of the [contract](contracts/epic/v1/README.md#fixtures).

[Get started](#2-start-mission-control-optional) shows how to run it on your own epics. To try it with the synthetic epic first:

```bash
cd kaiba
bun install
bun run build:e2e && bun run dev:fixture   # http://127.0.0.1:3030
```

The systemd service from `kaiba/scripts/deploy-local.sh` only listens on this machine. The script also offers it to your own tailnet over HTTPS, and never to the public internet. It stops when Tailscale is not running, unless you set `KAIBA_TAILNET_HOST` and `KAIBA_TAILNET_IP` to nothing, as [above](#2-start-mission-control-optional).

### Chat

The **Chat** view of an epic has the assistant, and below it the agents of that epic: the orchestrator first, then those that need you. Each one shows its role. Pick one to read its session and to write to it. The search also finds the agents of other epics, and the list can be wider or narrower. That works without the setup below.

**Images, videos and HTML.** When a message names a local image (PNG, JPEG, GIF, WebP or SVG), the chat shows it, and a click enlarges it. A local video (MP4, M4V, WebM, MOV or OGV, up to 64 MiB) that a message names or links to plays in the message, if the browser knows its format. A link to another local file shows its label and path, and a link that a page cannot open, such as `t3-thread://`, shows its label. Images that you attached in T3 Code are there, too, and so are videos, except when Kaiba can only read T3 Code's own log of a thread. A bare `http` or `https` address is a link, and so is one in angle brackets (`<mailto:...>` as well). An address with `*` or `~~` in it stays text. HTML in a message, or an HTML file that it links to, has a **Code** and a **Preview** button. The preview has the styles and embedded pictures of the page, but runs no scripts and loads nothing. Kaiba only shows files from the checkout of the session, from the attachments of its thread in T3 Code, and from the temp folder of the session or its issue. It refuses hidden files, folders for secrets, and hidden folders other than a few that tools write screenshots to. An image or a video from another site stays a link. Who can read a session can also see these files.

Ask the assistant what needs your attention, what an agent is doing, or why an issue is stuck. It can open the right page for you, and it can prepare a new epic or a one-shot change.

**Set it up**

1. Create the file `~/.config/kaiba/kaiba.env`, which only you can read:

   ```bash
   mkdir -p ~/.config/kaiba
   touch ~/.config/kaiba/kaiba.env
   chmod 600 ~/.config/kaiba/kaiba.env
   ```

2. Open it in an editor and add at least one of these lines:

   | Line | What it is for |
   | --- | --- |
   | `KAIBA_ANTHROPIC_API_KEY=...` | Anthropic |
   | `KAIBA_OPENAI_API_KEY=...` | OpenAI, also for voice |
   | `KAIBA_GEMINI_API_KEY=...` | Google Gemini, also for voice |
   | `KAIBA_OPENCODE_GO_API_KEY=...` | OpenCode Go |
   | `KAIBA_OPENCODE_AUTH=1` | Uses the login that OpenCode has on this machine |
   | `KAIBA_LMSTUDIO_MODEL=...` | The name of a model in LM Studio on this machine |

3. Restart Kaiba. The service reads the file by itself: `systemctl --user restart kaiba`. If you start Kaiba by hand, load the file first. From the `kaiba` folder:

   ```bash
   set -a; . ~/.config/kaiba/kaiba.env; set +a
   bun run start
   ```

Kaiba uses only keys whose names start with `KAIBA_`, so it does not spend one that belongs to your agents. The exception is `KAIBA_OPENCODE_AUTH=1`: the chat then uses the OpenCode login of your agents, and its quota. Without any of these lines, the chat is off and says what is missing. Everything else works as before.

Choose the model on the **Settings** page. It also has the order in which Kaiba tries other models when one fails. These choices are in `ai-settings.json` next to the database, by default in `~/.local/state/agent-world/kaiba`. Keys are never in that file, and no page shows them. A conversation is only in the memory of Kaiba, so it is gone after a restart.

**Use it from another device**

On the machine itself, the chat works right away. Over Tailscale, it is off until you say who may use it. Add their Tailscale logins to the same file, separated by commas:

```bash
KAIBA_OPERATORS=alice@example.com,bob@github
```

Everybody else on your tailnet can still read the pages, but not use the chat or its settings. All users in this list share one conversation and the same settings.

**Start a run**

Ask for it, for example "Add CSV export to the reports page of example/app". The chat answers with a card that shows the repository, the folder and the whole goal. Nothing starts before you click **Start the run**, and the model cannot click it. A card waits for 10 minutes.

Kaiba then starts Claude Code with the [`kaiba`](skills/kaiba/SKILL.md) or [`oneshot`](skills/oneshot/SKILL.md) skill, so `claude` and the harness must be installed on the machine. Good to know before you click:

- The agent works alone. Kaiba tells it to use a new worktree and a new branch. It has the permissions of your own Claude Code settings. Whatever would ask you for permission is denied.
- It can change files, push, open pull requests and use up your quota.
- It only works for a repository that already has an epic in Kaiba and a checkout on this machine.
- At most three of these runs are active at once. A run goes on when you close the page or restart Kaiba. The card can tell you how it ended, but it has no button to stop it.

**Speak to it**

Every chat has two buttons for speech. The microphone writes what you say into the message, and you send it yourself. The other one listens hands-free until you click it again: the assistant gets what you said after a short pause, and for an agent the words wait in your draft. Alt+V turns listening on and off in the Chat view. It stops when you leave the page. For a listen button on all other pages, turn on **Floating VAD button** in the settings. The answer then opens next to the page. The settings can also turn off speech to text or hands-free listening, or change the shortcut. The browser only gives a page the microphone over HTTPS or on `localhost` and `127.0.0.1`.

Three ways turn speech into text, and Kaiba takes the first one that is there:

1. **A provider**, with one of the keys for voice above.
2. **This device.** A speech model runs in your browser. Kaiba asks before it loads one: 43 MB for the smallest, 79 MB for a good start. It comes from huggingface.co once and stays in the browser.
3. **This browser**, after you have agreed to it once.

You can choose one of them in the settings, and load or delete the models there.

**Where your data goes**

- **To the provider of the chat model:** your messages, the address of the page you are on, and whatever the chat looks up to answer. That can be titles, goals, events and hazards of your epics, the latest words of agent sessions, and the state of this machine. Kaiba removes what looks like a key or a password, but that cannot find everything. With LM Studio, this stays on your machine.
- **To the provider of the transcription model:** the recording of what you say. This model has its own setting.
- **To the vendor of your browser:** what you say, if you agree to **This browser** for speech. Chrome, for example, can send it to Google. Kaiba has no control over that.
- **Nowhere:** what you say, when a model on your device turns it into text. Hugging Face only sees that your browser loads the model.

**What it does not protect from**

Programs that run as your own user can read the environment of Kaiba, and the keys in it. They can also use the chat and start a run, because Kaiba cannot tell them from you. This includes your coding agents. Use keys with a spending limit.

Text in an epic or a session can try to give the model orders. It can then at most show you a wrong answer, open another page of Kaiba or prepare a card. So read the whole goal before you start a run.

## Risk Tiers

Choose the amount of review ceremony by specifying a tier in your `oneshot` request. If you do not specify one, T2 standard is the default.

| Tier | Typical work | Drafts | Task reviews | Council |
| --- | --- | --- | --- | --- |
| **T1 fast** | Internal tools, dashboards, config, UI polish | Inline spec and plan | Skipped | One available reviewer; red-only, one round |
| **T2 standard (default)** | Ordinary product features and integrations | Delegate when complex | One merged spec and quality review per wave/milestone checkpoint | All available seats; red-only, one round |
| **T3 critical** | Auth, secrets, finance, irreversible migrations, public releases | Full delegated draft workflow | Separate spec and quality reviews at wave/milestone checkpoints, plus final review | Full available council; red and yellow findings, up to three rounds default (absolute max five only under explicit exceptional circumstances); a unanimous PASS skips the captain ruling (unless a previously accepted unresolved finding is re-raised) and backlogs yellows; rulings accept only blocking defects |

Example requests:

> Use oneshot fast to polish the internal reports dashboard.

> Use oneshot standard to add CSV export to the reports page.

> Use oneshot tier 3 to change account authorization rules.

The tier words apply to the harness execution mode, not feature names. For example, asking for a fast checkout does not automatically select T1.

T1 selects one available reviewer in configured seat priority order.

Risk audits auto-escalate work that crosses critical boundaries. T1 and T2 also escalate to T3 when accepted council reds or unresolved FAIL votes require fresh review. Escalation never downgrades or resets an existing run's review or budget history.

Every tier retains delegated implementation, TDD for behavior changes, actual verification, applicable CI checks, same-HEAD merge evidence and runtime cleanup. Lower tiers reduce ceremony, not correctness requirements. The diagram above shows the full T3 path.

Rerun oneshot in the same worktree to resume. The selected tier and escalation history survive interrupts and budget stops. You may explicitly raise the tier on resume, never lower it.

## Standalone skills and seats

`oneshot` runs the full end-to-end pipeline when explicitly invoked, while every individual skill (`shape`, `plan`, `codebase-design`, `domain-modeling`, `dispatch`, `tdd`, `debug`, `verify`, `council`, `make-ci-green`, `land`, `kaiba`, `babysit`) and worker seat (`scout`, `tester`, `patch`, `implementer`, `implementer-deep`) also works standalone across T3 Code, Claude Code, Codex, Antigravity, and OpenCode without requiring `oneshot-state.md` or pipeline boilerplate.

## Project backlog

The `--pm <tracker>` option configures both `issue_tracker:` (for Epic Mode parent and child tickets) and `backlog_tracker:` (for deferred council findings and risk-tier auto-deferred task/council yellows filed after merge) under `## Project management` in `PROVIDERS.md`.

| Installer option | Choices | Default |
| --- | --- | --- |
| `--pm <tracker>` | `github`, `linear`, `jira`, `auto`, `none` | `github` |

Backlog tracker (`--pm`) in `auto` mode tries GitHub via an authenticated `gh`, then Linear MCP, then Jira MCP. With `none`, epic tracking stays local and deferred findings stay in the PR.

## Further reading

- [Harness contracts](AGENTS.md)
- [`oneshot` workflow](skills/oneshot/SKILL.md)
- [Epic contract v1](contracts/epic/v1/README.md)

## License

MIT. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
