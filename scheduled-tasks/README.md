# Scheduled Tasks

Weekly unattended maintenance prompt for T3 Code `schedule_task`.

## Jobs

| Job | Template | Mode | Primary output |
| --- | --- | --- | --- |
| Chief Inspector | `jobs/chief-inspector.md` | `pr-capable` | 3-stage weekly sweep: parallel security/codestyle/GC codebase audit (optional <=5-file merged fix PR + PR/branch housekeeping), full parallel GitHub issue sweep & cleanup, and reconciled North Star backlog reprioritization |

Every rendered prompt is `preamble.md` followed by the job body. The preamble holds the shared contract:

- runs on **Gemini 4 Neon** (`antigravity/gemini-4-neon`, `thought_level: "high"`), fanning out parallel read-only Antigravity subagents (`gemini-4-neon` / `gemini-helium`) for codebase and issue sweeps;
- **standardized v6 `preflight:` YAML contract** executed before any discovery or edits;
- **no `oneshot` harness or 3-seat `council`**: implementation is done directly on Gemini 4 Neon, and any code change is reviewed by a fresh **Gemini 4 Neon** (`antigravity/gemini-4-neon`, `thought_level: "high"`) reviewer via `delegate_task`;
- **only critical and highly important findings** are fixed or ticketed (unimportant findings are ignored);
- **small PR scope**: at most 1 PR per run, capped at 5 files, brought into a mergeable state (green CI + passing Gemini 4 Neon review) and merged;
- GitHub issues in the project repo are always the project board and only tracker (Linear is retired; jobs never touch it);
- dedupe through the `sched:<job-id>` GitHub issue label and the `sched/<job-id>/...` branch prefix;
- the `housekeeping:` and `outcome:` lines.

## Preflight contract (v6)

Every job starts with Ground Rule 1 (**Preflight**) and emits a machine-readable `preflight:` YAML block in its final report before the summary and `outcome:` line:

- **Required vs optional CLI probing:** verifies required CLIs (`git`, `gh`) via `command -v` (`tools_required`: `present|missing`) and probes each job's front matter `optional_tools` (`tools_optional`: `present|missing`, including workspace-local binaries such as `node_modules/.bin`). Missing optional tools never block a run; the job falls back to native project tooling and manual review.
- **GitHub access (required):** verifies `gh auth status` and `gh repo view <repo> --json nameWithOwner,defaultBranchRef,visibility`.
- **Repository & branch state (required):** runs `git fetch --all --prune`, detects the default branch on the remote tracking `<repo>` (handling forks), and records the tracking remote tip SHA.
  - `pr-capable` jobs require a clean checkout before branching.
  - `issues-only` jobs record `clean` or `dirty` and inspect `<remote>/<default-branch>` directly when dirty.
- **Toolchain & dependencies:**
  - `pr-capable` jobs verify pinned toolchain files (`.mise.toml`, `.tool-versions`, `.nvmrc`, `package.json`, `rust-toolchain.toml`, `pyproject.toml`), required runtimes, and installed dependencies (plus any optional `toolchain` note from column 3 of `projects.tsv`).
  - `issues-only` jobs ignore column 3 and record `toolchain: n/a`.
- **Configured provider reachable:** calls `orchestrator_capabilities` once to check `antigravity/gemini-4-neon` (`thought_level: "high"`). Required for `pr-capable` jobs (for mandatory fresh review); non-blocking for `issues-only` jobs.
- **Outstanding work reconciliation:** lists open `head:sched/<job-id>` PRs and open `sched:<job-id>` issues before starting work so existing items are updated instead of duplicated.
- **Fast-fail & blocker tokens:** if any required check fails, the run stops immediately, emits `preflight:` with `status: blocked` (recording `not-checked` for any check skipped after fast-failing), and ends with `outcome: blocked <blocker-token>`:
  - All jobs (`issues-only` and `pr-capable`): `missing-cli-<tool>`, `gh-auth-failed`, `gh-repo-inaccessible`, `git-remote-unreachable`.
  - Additional `pr-capable` blocker tokens: `dirty-working-tree`, `toolchain-mismatch`, `missing-dependencies`, `review-model-unreachable`.

## Job front matter

Each file in `jobs/*.md` defines YAML front matter consumed by `render.sh`:

- `id`: job identifier (matches filename stem; `render.sh` validates that front matter `id` matches the `<job-id>` argument).
- `title`: human-readable job title.
- `version`: template version (`6`).
- `mode`: `pr-capable` or `issues-only` (controls checkout, toolchain, provider reachability, and fast-fail blocker tokens).
- `optional_tools`: comma-separated list of optional CLI tools probed during preflight.

## Placeholders and registry

| Placeholder | Source |
| --- | --- |
| `{{PROJECT}}` | `projects.tsv` column 1 |
| `{{REPO}}` | `projects.tsv` column 2 (`owner/name`) |
| optional `toolchain` hint | `projects.tsv` column 3 (appended literally to `TOOLCHAIN_RULE` for `pr-capable` jobs; ignored for `issues-only`) |
| `{{JOB_ID}}`, `{{JOB_TITLE}}`, `{{TEMPLATE_VERSION}}` | job front matter |
| `{{OPTIONAL_TOOLS}}`, `{{TOOLS_OPTIONAL_YAML}}` | derived from job front matter `optional_tools` |
| `{{TOOLS_REQUIRED_RULE}}`, `{{TOOLS_REQUIRED_YAML}}`, `{{CHECKOUT_RULE}}`, `{{TOOLCHAIN_REQUIREMENT}}`, `{{TOOLCHAIN_RULE}}`, `{{TOOLCHAIN_YAML}}`, `{{PROVIDER_REQUIREMENT}}`, `{{PROVIDER_RULE}}`, `{{BLOCKER_TOKENS}}` | derived by `render.sh` from job `mode` (and optional `projects.tsv` column 3) |

`projects.tsv` is gitignored because this repo is public. Copy `projects.example.tsv` and fill in your projects. The file is tab-separated (`<project>\t<owner/repo>[\t<toolchain>]`).

## Render and schedule

```sh
scheduled-tasks/render.sh chief-inspector acme scheduled-tasks/projects.example.tsv
```

When using your local `scheduled-tasks/projects.tsv`, omit the third argument:

```sh
scheduled-tasks/render.sh chief-inspector <project>
```

Pass the output as the `prompt` to T3 Code `schedule_task`, with these settings:

- the project's `projectId` (create the scheduled task from an `antigravity/gemini-4-neon` `high` session so T3 Code binds it to Gemini 4 Neon High);
- the target machine's `environmentId` (when targeting a linked environment);
- `schedule: {type: "fixed_time", timeOfDay: "HH:MM", weekdays: [0]}` (Sunday night);
- `bindToCurrentThread: false`, so each run gets its own thread.

When you change a template, bump `version` in its front matter, re-render, and update the existing task by `scheduledTaskId` (or delete and recreate it from an `antigravity/gemini-4-neon` `high` thread when changing the task's execution model). Do not leave duplicate tasks.

## Default weekly slots (Sunday nights)

Slots are staggered by 30 minutes so runs do not collide on quota pools.

| Job | project-a | project-b | project-c |
| --- | --- | --- | --- |
| chief-inspector | 22:00 | 22:30 | 23:00 |
