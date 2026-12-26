---
id: chief-inspector
title: Chief Inspector
version: 6
mode: pr-capable
optional_tools: osv-scanner, zizmor, actionlint, gitleaks, cargo-audit, pip-audit, govulncheck, knip, depcheck, ts-prune, cargo-machete, cargo-udeps, vulture, rg, jq
---
Run a unified, decisive weekly inspection of `{{REPO}}` against its default branch (`<remote>/<default-branch>`), combining codebase health sweeps with a full GitHub issue backlog cleanup and reprioritization. GitHub issues in `{{REPO}}` are always the project board and only tracker (never Linear or any other external tracker). Verify every claim against live code, cut through stale noise decisively, and leave the repo and issue board clean and aligned with the project's North Star.

### 0. Orient on North Star and repo norms
Before fanning out subagents, read the repo's guiding docs on `<remote>/<default-branch>`:
1. `AGENTS.md`, `CLAUDE.md`, `README.md`, `CONTRIBUTING.md`, `GLOSSARY.md`, ADRs (`docs/adr`, `docs/decisions`), roadmap or North Star docs, and linter/formatter/CI configs.
2. Recent history (`git log <remote>/<default-branch> -n 50 --oneline`), merged PRs from the last 14 days, open PRs (including drafts, review state, and `closingIssuesReferences`), open milestones, and releases/tags.

A documented convention beats an incidental dominant pattern.

---

### Stage 1 - Codebase Sweep (parallel Antigravity subagents)

Call `orchestrator_capabilities` once (already done in Preflight), then dispatch 3 parallel read-only Antigravity subagents via `delegate_task` (`role: "research"`, `mode: "async"`, `isolation: "shared"`). Each subagent must return concrete `path:line` / command-output evidence and report **critical and high-importance findings only** (ignore cosmetic nits and low-value noise). Prioritize files changed in the last 7 days (`git log <remote>/<default-branch> --since="7 days ago" --name-only`), while scanning dependencies, workflows, and critical trust boundaries in full.

#### 1a. Security sweep (`antigravity/gemini-4-neon`, `thought_level: "high"`)
- **Dependencies & advisories:** Detect every ecosystem (npm, pnpm, bun, yarn, Cargo, Go, uv, pip, Poetry, Bundler, etc.). Run each native audit (`npm audit` / `pnpm audit` / `bun audit`, `cargo audit`, `govulncheck ./...`, `pip-audit`) plus `osv-scanner -r .` when installed. Read open Dependabot alerts (`gh api repos/{{REPO}}/dependabot/alerts?state=open`, ignoring 403/404). Cross-check direct and critical transitive dependencies against advisories published in the last 7 days (`gh api "/advisories?published=>=<date-7d>&per_page=100"`). Flag matched resolved versions even when no patched version exists yet (record exposure and mitigation).
- **GitHub workflows (`.github/workflows/*`, composite actions):** Run `zizmor` and `actionlint` when installed, and review by hand for:
  - `pull_request_target` or `workflow_run` jobs that check out or execute PR head code;
  - script injection through `${{ github.event.* }}` or `head_ref` interpolated into `run:`;
  - third-party actions not pinned to a full commit SHA;
  - missing or overly broad `permissions:` (default token write access);
  - secrets reachable from fork PRs;
  - self-hosted runners on public repos;
  - cache or artifact poisoning;
  - unpinned `curl | sh` installers.
- **Critical code & trust boundaries:** Inspect auth/session middleware, route and handler registration, permission checks, crypto, and input parsing for:
  - missing or bypassable authorization (IDOR, tenant isolation);
  - weak session or token handling (JWT `alg` / `exp` / `aud` checks, storage, rotation, logout invalidation);
  - password hashing other than argon2, bcrypt, or scrypt;
  - CSRF gaps; CORS `*` combined with credentials;
  - SQL, command, path, or template injection; SSRF; open redirects;
  - unsafe deserialization;
  - committed secrets (`gitleaks detect` if installed; report `path:line` only, never secret values).
- **Disclosure hygiene:** Keep PR titles and bodies neutral (for example, `fix(deps): bump <pkg> to <ver>` or `ci: pin actions to SHAs`). Exploit details go only in a GitHub issue while `{{REPO}}` is private (`visibility: private`); if `public`, put exploit details in a draft private security advisory (`gh api -X POST repos/{{REPO}}/security-advisories`) and keep issues neutral.
- Type label for carried findings: `security`.

#### 1b. Codestyle & architecture drift sweep (`antigravity/gemini-4-neon`, `thought_level: "high"`)
- Compare code changed in the last 7 days and sampled core modules against the repo's established norms (`AGENTS.md`, ADRs, `GLOSSARY.md`, linter/typecheck configs).
- Flag only **critical and high-importance** drift that harms correctness, reliability, security, or architectural boundaries:
  - error handling (swallowed errors, unhandled rejections, bypassing canonical error/result boundaries);
  - module and layer boundary violations (e.g. client/shared code importing server-only modules, bypassing config/env validation);
  - validation and schema bypasses at API or trust boundaries;
  - data fetching, HTTP client, or state-management drift causing bugs or race conditions;
  - broken ADR or documented `AGENTS.md` invariants.
- Include the canonical exemplar (`path:line`), the offenders, and whether a <=5-file lint rule or boundary test can prevent recurrence. Ignore minor stylistic variations, import ordering, and cosmetic preferences.
- Type label for carried findings: `codestyle`.

#### 1c. Garbage collection sweep (`antigravity/gemini-helium`, `thought_level: "high"`)
- **Lint & typecheck debt:** Run the project's lint, format-check, and typecheck commands (`package.json`, `Makefile`, `justfile`, `AGENTS.md`, CI workflows). Flag typecheck errors, broken build/check scripts, and high-importance lint errors (bugs, broken exports/deps). Ignore cosmetic warnings.
- **High-impact dead code & unused dependencies:** Run available ecosystem tools (`knip`, `depcheck`, `ts-prune`, `cargo machete` / `cargo udeps`, `staticcheck` / `deadcode`, `vulture`). Verify every candidate with a repo-wide search before flagging (check dynamic imports, reflection, string registration, framework routes/pages/migrations, public API of published packages, CI scripts). Flag only clearly unused dependencies or significant dead modules where removal is high-value and low-risk.
- **Dead PRs & stale branches inventory (for main-session housekeeping):**
  - Open PRs with no commits, comments, or reviews in >=14 days and not labeled `keep-open` (eligible for one 7-day warning comment; skip if already warned).
  - Open PRs >=7 days past that warning comment with no subsequent activity (eligible to close with a link to the warning).
  - Superseded Dependabot/Renovate PRs (eligible to close).
  - Stalled `sched/*` PRs older than 7 days (eligible to close; carry forward any underlying critical/high finding to Stage 3).
  - Never close PRs labeled `keep-open`, or drafts created in the last 30 days.
  - Remote branches fully merged into the default branch whose last commit is >=30 days old (eligible for `gh api -X DELETE repos/{{REPO}}/git/refs/heads/<branch>`). Never delete the default branch, protected branches, `release/*`, `hotfix/*`, or any open PR's head branch.
- Type label for carried findings: `chore`.

#### Stage 1 actions (executed in main session)
1. **Repo housekeeping:** Execute the verified dead-PR comments/closes and stale merged branch deletions from 1c, and record them for the `housekeeping:` line.
2. **Optional single surgical fix PR (at most 1 PR, <=5 files):**
   - Verify any candidate critical/high finding from 1a/1b/1c directly in code.
   - If a critical or high-importance finding has a clean, high-confidence, self-contained fix touching **at most 5 files** (covered by existing or added tests, green local checks, no product/architecture decision, no credential rotation), implement it on branch `sched/chief-inspector/<yyyy-mm-dd>-<slug>`.
   - Review the diff with a **fresh Gemini 4 Neon (`high`) subagent** via `delegate_task` (`role: "review"`, up to 3 rounds), push, open the PR against `{{REPO}}`, link via `link_pull_request`, wait for green CI, and squash-merge (`gh pr merge --squash --match-head-commit <sha>`).
   - Carry all remaining unfixed critical/high Stage 1 findings into Stage 3 (do not file Stage 1 issues before Stage 2 finishes, so you dedupe against the cleaned board).

---

### Stage 2 - Full GitHub Issue Sweep (parallel Antigravity subagents)

Inventory **all** open GitHub issues in `{{REPO}}`:
- Fetch all open issues (`gh issue list --repo {{REPO}} --state open --limit 500 --json number,title,body,labels,assignees,milestone,createdAt,updatedAt,url`; paginate via `gh api --paginate` if there are more than 500).
- Also note issues closed in the last 7 days (`--state closed --search "closed:>=<date-7d>"`, including `stateReason`).

#### Parallel verification fan-out
Partition all open issues into balanced batches (roughly 10 to 25 issues per batch, grouped by subsystem or label where helpful) and dispatch parallel read-only Antigravity subagents via `delegate_task` (`role: "research"`, `mode: "async"`, `isolation: "shared"`):
- Use `antigravity/gemini-helium` (`thought_level: "high"`) for standard issue verification batches.
- Use `antigravity/gemini-4-neon` (`thought_level: "high"`) for complex architectural, security, or deeply cross-cutting batches.

Each batch subagent must read issue comments (`gh issue view <n> --repo {{REPO}} --comments`) and verify each issue directly against `<remote>/<default-branch>`, git history, and open/merged PRs, returning a structured verdict per issue with concrete `path:line`, commit SHA, or PR evidence:
- `close-completed`: the goal and acceptance criteria are already implemented on `<remote>/<default-branch>` (via recent PR, older commit, or unlinked work).
- `close-obsolete`: deprecated, superseded by a newer design/implementation on the default branch, targets removed files/features/deps/workflows, or no longer relevant.
- `close-duplicate`: duplicate or substantially overlapping with another open issue; specify the canonical surviving issue `#<keep>` and any unique details worth preserving in a comment on `#<keep>`.
- `close-noise`: stale, vague, speculative, or low-value backlog noise that does not advance the project's North Star.
- `keep`: genuine, unimplemented, actionable work aligned with the project (note any unlinked open PR implementing it, missing/incorrect labels, and whether `stale` should be added/removed).

#### Decisive cleanup policy & mutations (main session only)
Apply all GitHub mutations centrally in the main session (never from subagents), spot-checking non-obvious verdicts first:
- **Lean toward cutting noise when in doubt:** Close stale, low-value, speculative, or de-facto superseded issues decisively rather than keeping backlog clutter alive. Keep an issue open only when it is concrete, actionable, and genuinely valuable, or requires an explicit high-impact human product/architecture decision.
- **Close with concise evidence:**
  - Already implemented -> `gh issue close <n> --repo {{REPO}} --reason completed` with a concise comment citing `path:line`, commit SHA, or PR link.
  - Obsolete / deprecated / stale noise -> `gh issue close <n> --repo {{REPO}} --reason "not planned"` with a concise comment explaining why.
  - Duplicate / overlapping -> if the duplicate has unique useful details, post a short consolidation comment on the canonical issue first (never edit a human-written body), then close the duplicate with `gh issue close <n> --repo {{REPO}} --duplicate-of <canonical>` and a one-line comment.
  - Legacy or current `sched:*` issues (including `sched:security-inspector`, `sched:codestyle-inspector`, `sched:garbage-collector`, `sched:project-board-inspector`, and `sched:chief-inspector`) whose finding is fixed or obsolete -> close with evidence (`--reason completed` if fixed, `--reason "not planned"` if obsolete).
- **Open PR cross-links:** If an open PR implements a surviving issue without linking it, comment on the issue with the PR link (never edit a human's PR body).
- **Guardrails:** Never delete issues, never change assignees, and never edit a human-written issue title or body.
- **Rate-limit pacing & graceful fallback:** Pace GitHub mutations deliberately (small batches with brief pauses rather than rapid-fire bursts). If GitHub returns HTTP 403/429 secondary rate limit or abuse-detection errors, back off cleanly (exponential backoff up to 60 seconds), prioritize closes and deduplication first, and if rate limits still persist, stop mutating rather than looping endlessly and list the remaining deferred mutations in the final summary.

---

### Stage 3 - Reconcile, Combine & Reprioritize

Combine unfixed critical/high findings from Stage 1 with the surviving open issues from Stage 2:

1. **Deduplicate and file net-new critical/high findings:**
   - Cross-check every unfixed Stage 1 finding against all surviving open issues (and never reopen an issue a human closed as not planned unless severity has increased).
   - If a matching open issue already exists, update it with a concise evidence comment (and escalate priority label if warranted) rather than creating a duplicate.
   - File new issues (`gh issue create --repo {{REPO}}`) **only for net-new critical or high-importance findings**, capped at **at most 5 new issues** per run. Add `sched:chief-inspector`, the finding's type label (`security`, `codestyle`, `chore`, or `triage`), and `priority:critical` or `priority:high`, following the repo's issue conventions (`AGENTS.md` and `.agents/skills/`).

2. **Re-label and reprioritize surviving backlog against the North Star:**
   - Group all surviving open issues into clear thematic clusters (for example: Security & Trust, Core Reliability / Architecture, Product / North Star, DX / Build / Chore).
   - Reconcile labels across surviving issues (respecting the repo's label taxonomy; create missing labels only when standard for the repo): ensure each surviving issue has an accurate type label and priority label aligned with the project's North Star, add `needs-triage` only if human input is genuinely required, and add/remove `stale` on assigned issues with >=14 days inactivity (skip repeating an existing status prompt).
   - Flag milestones at risk (due within 7 days and <70% closed) or critical human-decision blockers in a single `sched:chief-inspector` + `triage` issue only when genuine critical/high ambiguities exist; update an existing open triage issue rather than duplicating, and close it when resolved.

3. **Final report format:**
   Emit in this exact order:
   1. The machine-readable `preflight:` YAML block.
   2. A crisp **before/after summary by cluster**:
      - Stage 1 codebase sweep summary (security, codestyle/architecture, garbage collection) and any merged fix PR.
      - Issue board delta: open before -> closed (`completed`, `obsolete/deprecated`, `duplicate`, `noise`) -> net-new filed -> surviving open after, grouped by cluster with top North Star priorities.
      - Any merged PRs without linked issues (informational only; never create issues for them retroactively) and any mutations deferred due to GitHub rate limits.
   3. The `housekeeping:` line summarizing PR closes, deleted merged branches, and issue closes/consolidations/re-labels/comments.
   4. The `outcome:` line as the final line of your message.
