#!/usr/bin/env bash
# Regression tests for oneshot Phase 0 intake sizing, Epic Mode,
# Issue Tracker Strategy, and install.sh --pm dual-key rendering.
set -euo pipefail
unset OPENCODE_CONFIG CODEX_HOME ANTIGRAVITY_CONFIG CLAUDE_CONFIG_DIR T3_USERDATA_DIR

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMPROOT="$(mktemp -d "${TMPDIR:-/tmp}/oneshot-epic-mode-test.XXXXXX")"
trap 'rm -rf "$TMPROOT"' EXIT

python3 - "$ROOT" "$TMPROOT" <<'PY'
from pathlib import Path
import os
import re
import subprocess
import sys

root = Path(sys.argv[1])
tmproot = Path(sys.argv[2])
failures = []

def read(relpath):
    return (root / relpath).read_text(encoding="utf-8")

def check(name, fn):
    try:
        fn()
        print(f"PASS: {name}")
    except AssertionError as exc:
        failures.append(f"FAIL: {name}: {exc}")
        print(f"FAIL: {name}: {exc}")

def require(condition, message):
    if not condition:
        raise AssertionError(message)

def section(text, heading):
    match = re.search(rf"^{re.escape(heading)}\s*$", text, re.MULTILINE)
    require(match is not None, f"missing heading {heading!r}")
    remaining = text[match.end():]
    next_section = re.search(r"^## ", remaining, re.MULTILINE)
    return remaining[:next_section.start()] if next_section else remaining

def subsection(text, heading):
    match = re.search(rf"^{re.escape(heading)}\s*$", text, re.MULTILINE)
    require(match is not None, f"missing heading {heading!r}")
    remaining = text[match.end():]
    next_section = re.search(r"^#{2,3} ", remaining, re.MULTILINE)
    return remaining[:next_section.start()] if next_section else remaining

def contains_all(text, needles, context):
    for needle in needles:
        require(needle in text, f"{context}: missing {needle!r}")

def contains_re(text, pattern, context):
    require(re.search(pattern, text, re.IGNORECASE | re.DOTALL) is not None,
            f"{context}: missing pattern {pattern!r}")

def pm_section(providers_path):
    require(providers_path.is_file(), f"missing PROVIDERS.md at {providers_path}")
    text = providers_path.read_text(encoding="utf-8")
    return section(text, "## Project management")

def run_install(home, *args):
    env = os.environ.copy()
    env["HOME"] = str(home)
    for key in ("OPENCODE_CONFIG", "CODEX_HOME", "ANTIGRAVITY_CONFIG",
                "CLAUDE_CONFIG_DIR", "T3_USERDATA_DIR"):
        env.pop(key, None)
    return subprocess.run(
        ["bash", str(root / "install.sh"), *args],
        env=env,
        stdin=subprocess.DEVNULL,
        capture_output=True,
        text=True,
    )

oneshot = read("skills/oneshot/SKILL.md")
epic_orchestrate = read("skills/epic-orchestrate/SKILL.md")
land = read("skills/land/SKILL.md")
agents = read("AGENTS.md")
readme = read("README.md")

# 1. Phase 0: INTAKE SIZING & ROUTING
def test_phase0():
    p0 = section(oneshot, "## Phase 0: INTAKE SIZING & ROUTING")
    contains_all(p0, (
        "tiny",
        "single-pr",
        "epic",
        "intake_track",
        "intake_reason",
        "## Epic Mode",
        "T3",
    ), "Phase 0")
    contains_re(p0, r"1\s*-\s*2\s*files", "Phase 0 tiny file count")
    contains_re(p0, r"(config|icon|asset|rename)", "Phase 0 tiny examples")
    contains_re(p0, r"(patch|implementer)", "Phase 0 tiny implement seat")
    contains_re(p0, r"verify", "Phase 0 tiny verify step")
    contains_re(p0, r"(merge|land)", "Phase 0 tiny merge/land step")
    contains_re(p0, r"feature\s+branch", "Phase 0 tiny feature branch")
    contains_re(p0, r"critical.*(surface|risk).*tiny|cannot\s+fast-track.*tiny",
                "Phase 0 critical-surface guard")
    contains_re(p0, r"(monotonic|upgrade).*single-pr",
                "Phase 0 monotonic upgrade to single-pr")
    contains_re(p0, r"Phases?\s*1\s*(->|to)\s*7", "Phase 0 single-pr Phases 1->7")
    contains_re(p0, r"Risk\s+Tiers?", "Phase 0 single-pr Risk Tiers")
    contains_re(p0, r"(subsystem|cross-app|multi-PR|multi-surface)",
                "Phase 0 epic criteria")

check("oneshot Phase 0 intake sizing & routing", test_phase0)

# The canonical Epic Mode text lives in epic-orchestrate. oneshot keeps sizing, delegation,
# the delegation-tool transport rule and a standalone fallback.
def epic_contract():
    return section(epic_orchestrate, "## Coordinator Contract")

# 2. Epic Mode
def test_epic_mode():
    transport = section(oneshot, "## Epic Mode")
    contains_all(transport, (
        "coordinator",
        "t3_thread_launch",
        "workspaceStrategy",
        "delegate_task",
        "childThreadId",
        "../epic-orchestrate/SKILL.md",
    ), "oneshot Epic Mode transport and delegation")
    epic = epic_contract()
    contains_all(epic, (
        "coordinator",
        "t3_thread_launch",
        "workspaceStrategy",
        "childThreadId",
        "epic_ticket:",
        "epic_child:",
        "AGENTS.md",
        "Issue Tracker Strategy",
    ), "Epic Mode")
    contains_re(epic, r"(parent\s+epic|epic\s+ticket).*(child\s+ticket|children)",
                "Epic Mode parent epic + child tickets")
    contains_re(epic, r"dedup", "Epic Mode issue deduplication")
    contains_re(epic, r"reuse|existing\s+ticket", "Epic Mode ticket reuse")
    contains_re(epic, r"`?none`?", "Epic Mode none tracker skip")
    contains_re(epic, r"isolated\s+worktree", "Epic Mode isolated worktree threads")
    contains_re(epic, r"(do\s+not|never)\s+force\s+full\s+`?oneshot`?",
                "Epic Mode child-sizing guard")
    contains_re(epic, r"(patch|direct\s+implement)", "Epic Mode lightweight/tiny child")
    contains_re(epic, r"full\s+`?oneshot`?.*(complex|meaty|high-risk|T3)",
                "Epic Mode full oneshot reserved for complex/T3")
    contains_re(epic, r"serializ.*merge|one\s+PR\s+at\s+a\s+time",
                "Epic Mode serialized merge")
    contains_re(epic, r"dependency\s+order", "Epic Mode dependency order")
    contains_re(epic, r"rebas", "Epic Mode rebase remaining PRs")
    contains_re(epic, r"(integrated|final)\s+verif", "Epic Mode final verification")
    contains_re(epic, r"(update|close).*(epic\s+ticket|epic)",
                "Epic Mode close/update epic ticket")
    contains_re(epic, r"cleanup", "Epic Mode final cleanup")

check("oneshot Epic Mode", test_epic_mode)

# 3. Issue Tracker Strategy
def test_issue_tracker_strategy():
    its = section(oneshot, "## Issue Tracker Strategy")
    contains_all(its, (
        "issue_tracker:",
        "backlog_tracker:",
        "## Project management",
        "PROVIDERS.md",
        "github",
        "linear",
        "jira",
        "auto",
        "none",
        "gh",
    ), "Issue Tracker Strategy")
    contains_re(its, r"fall(ing)?\s+back\s+to\s+`?backlog_tracker:?`?",
                "Issue Tracker Strategy fallback to backlog_tracker")
    contains_re(its, r"default[^.\n]*`?github`?",
                "Issue Tracker Strategy default github")
    contains_re(its, r"linear.*(mcp|cli)", "Issue Tracker Strategy linear")
    contains_re(its, r"jira.*(mcp|cli)", "Issue Tracker Strategy jira")
    contains_re(its, r"auto.*github.*linear.*jira.*none",
                "Issue Tracker Strategy auto resolution order")
    contains_re(its, r"none.*(local|state).*(PR|pull\s+request)",
                "Issue Tracker Strategy none local tracking")
    contains_re(its, r"(no\s+custom\s+MCP|no\s+custom.*SDK|no.*API\s+client)",
                "Issue Tracker Strategy no custom connector")
    contains_re(its, r"(other|any)\s+.*tracker.*(CLI|MCP)",
                "Issue Tracker Strategy arbitrary tracker")

check("oneshot Issue Tracker Strategy", test_issue_tracker_strategy)

# 4. State Artifact canonical keys
def test_state_artifact():
    state = section(oneshot, "## State Artifact")
    contains_all(state, (
        "intake_track",
        "intake_reason",
        "epic_ticket",
        "epic_child:",
    ), "oneshot State Artifact")

check("oneshot State Artifact canonical keys", test_state_artifact)

# 5. install.sh end-to-end checks
def test_install_default():
    home = tmproot / "default-home"
    home.mkdir(parents=True)
    res = run_install(home, "--target", "opencode")
    require(res.returncode == 0, f"default install failed ({res.returncode}): {res.stderr}")
    pm = pm_section(home / ".config/opencode/PROVIDERS.md")
    contains_all(pm, ("backlog_tracker: github", "issue_tracker: github"),
                 "default install PROVIDERS.md")

def test_install_pm_values_and_refresh():
    for val in ("github", "linear", "jira", "auto", "none"):
        home = tmproot / f"pm-{val}-home"
        home.mkdir(parents=True)
        res = run_install(home, "--target", "opencode", "--pm", val)
        require(res.returncode == 0, f"--pm {val} failed ({res.returncode}): {res.stderr}")
        providers = home / ".config/opencode/PROVIDERS.md"
        pm = pm_section(providers)
        contains_all(pm, (f"backlog_tracker: {val}", f"issue_tracker: {val}"),
                     f"--pm {val} initial install")
        res2 = run_install(home, "--target", "opencode", "--force")
        require(res2.returncode == 0,
                f"--pm {val} --force refresh failed ({res2.returncode}): {res2.stderr}")
        pm2 = pm_section(providers)
        contains_all(pm2, (f"backlog_tracker: {val}", f"issue_tracker: {val}"),
                     f"--pm {val} preserved after --force")

def test_install_all_and_verify():
    home = tmproot / "all-home"
    home.mkdir(parents=True)
    res = run_install(home, "--target", "all", "--pm", "github")
    require(res.returncode == 0, f"--target all failed ({res.returncode}): {res.stderr}")
    targets = {
        "opencode": home / ".config/opencode/PROVIDERS.md",
        "codex": home / ".codex/PROVIDERS.md",
        "claude": home / ".claude/PROVIDERS.md",
        "antigravity": home / ".gemini/config/skills/_harness/PROVIDERS.md",
    }
    for name, path in targets.items():
        pm = pm_section(path)
        contains_all(pm, ("backlog_tracker: github", "issue_tracker: github"),
                     f"--target all ({name})")
    ver = run_install(home, "--target", "all", "--verify")
    require(ver.returncode == 0,
            f"--target all --verify failed ({ver.returncode}): {ver.stdout}\n{ver.stderr}")

check("install.sh default renders backlog_tracker and issue_tracker github", test_install_default)
check("install.sh --pm values render and preserve across --force", test_install_pm_values_and_refresh)
check("install.sh --target all --pm github and --verify", test_install_all_and_verify)

# 6. AGENTS.md, skills/land/SKILL.md, README.md alignment
def test_agents_alignment():
    raw_bytes = len(agents.encode("utf-8"))
    lines = len(agents.splitlines())
    require(raw_bytes < 23900, f"AGENTS.md is {raw_bytes} bytes (must be < 23900)")
    require(lines <= 150, f"AGENTS.md is {lines} lines (must be <= 150)")
    pm_lines = [line for line in agents.splitlines() if "Project management" in line]
    require(pm_lines, "AGENTS.md missing Project management line")
    pm_line = "\n".join(pm_lines)
    contains_all(pm_line, ("backlog_tracker", "issue_tracker"),
                 "AGENTS.md Project management line")

def test_land_alignment():
    part4 = section(land, "## Part 4 - Backlog tickets (after merge)")
    contains_all(part4, ("issue_tracker", "backlog_tracker", "github"),
                 "land Part 4")

def test_readme_alignment():
    contains_all(readme, (
        "tiny",
        "single-pr",
        "epic",
        "Epic Mode",
        "issue_tracker:",
        "backlog_tracker:",
        "--pm",
    ), "README.md")

check("AGENTS.md size limits and Project management line", test_agents_alignment)
check("skills/land/SKILL.md Part 4 issue_tracker alignment", test_land_alignment)
check("README.md intake sizing, Epic Mode, and --pm docs", test_readme_alignment)

# 7. Council review regression checks (F1-F4)
def test_f1_tiny_council_exemption():
    land_rules = section(land, "## Rules")
    contains_all(land_rules, (
        "intake_track: tiny",
        "sizing=tiny",
        "<=2",
        "risk_tier_audit:",
        "result=ok",
        "tests_status: green",
        "no-tests",
    ), "land Rules tiny council exemption (F1)")
    contains_re(land_rules, r"exempt.*council_verdict",
                "land Rules tiny exemption from council_verdict (F1)")
    contains_re(land_rules, r"no\s+`?T3`?\s+critical\s+risk\s+surface",
                "land Rules tiny no critical surface (F1)")
    contains_re(land_rules, r"zero\s+unresolved.*(finding|FAIL)",
                "land Rules tiny zero unresolved findings/FAIL (F1)")

    agents_review = subsection(agents, "### Review contracts")
    contains_all(agents_review, (
        "intake_track: tiny",
        "sizing=tiny",
        "<=2 files",
        "risk_tier_audit:",
        "result=ok",
        "no-tests",
    ), "AGENTS.md Review contracts tiny exemption (F1)")
    contains_re(agents_review, r"merge\s+without\s+`?council_verdict`?",
                "AGENTS.md Review contracts merge without council_verdict (F1)")
    contains_re(agents_review, r"no\s+critical\s+surface",
                "AGENTS.md Review contracts no critical surface (F1)")
    contains_re(agents_review, r"green\s+actual\s+checks",
                "AGENTS.md Review contracts green actual checks (F1)")
    contains_re(agents_review, r"zero\s+unresolved\s+FAIL/findings",
                "AGENTS.md Review contracts zero unresolved FAIL/findings (F1)")

def test_f2_tiny_epic_state_lifecycle():
    p0 = section(oneshot, "## Phase 0: INTAKE SIZING & ROUTING")
    epic = epic_contract()
    state = section(oneshot, "## State Artifact")

    for name, block in (("Phase 0", p0), ("State Artifact", state)):
        contains_all(block, (
            'mkdir -p "$(git rev-parse --git-dir)/info"',
            "run_id:",
            "dispatch_adapter",
            "primary_rungs",
            "intake_track:",
            "intake_reason:",
            "risk_tier_requested",
            "risk_tier",
            "risk_tier_audit:",
            "oneshot-state.md",
            "runtime-resources/<run-id>/",
        ), f"{name} tiny/epic state bootstrap & cleanup (F2)")
        contains_re(block, r"same-HEAD\s+diff.*risk_tier_audit:.*result=ok",
                    f"{name} tiny same-HEAD diff risk_tier_audit result=ok (F2)")
        contains_re(block, r"(remove|delete).*oneshot-state\.md.*runtime-resources/<run-id>/",
                    f"{name} tiny/epic completion state & handle removal (F2)")

    contains_all(epic, (
        'mkdir -p "$(git rev-parse --git-dir)/info"',
        "run_id:",
        "dispatch_adapter",
        "primary_rungs",
        "risk_tier_requested",
        "risk_tier",
        "risk_tier_audit:",
        "oneshot-state.md",
        "runtime-resources/<run-id>/",
    ), "Epic Mode state bootstrap & cleanup (F2)")
    contains_re(epic, r"(remove|delete).*oneshot-state\.md.*runtime-resources/<run-id>/",
                "Epic Mode completion state & handle removal (F2)")

def test_f3_epic_child_merge_ownership_and_gates():
    epic = epic_contract()
    contains_all(epic, (
        "coordinator-owned",
        "auto-approve",
        "Keep PR open",
    ), "Epic Mode child merge ownership & gate propagation (F3)")
    contains_re(epic, r"never\s+merge\s+directly\s+to\s+the\s+default\s+branch",
                "Epic Mode children never merge directly to default (F3)")
    contains_re(epic, r"Gate\s*1\s*/\s*2",
                "Epic Mode child Gate 1/2 propagation (F3)")
    contains_re(epic, r"Gate\s*3.*Keep\s+PR\s+open",
                "Epic Mode child Gate 3 Keep PR open (F3)")
    contains_re(epic, r"PR\s+URL.*head\s+SHA.*(verification|council)",
                "Epic Mode child handback evidence (F3)")

def test_f4_epic_coordinator_merge_deploy_guardrail():
    epic = epic_contract()
    contains_re(epic, r"Gate\s*3.*merge\s+authorization|explicit\s+user\s+merge\s+authorization",
                "Epic Mode coordinator Gate 3 / explicit merge authorization (F4)")
    contains_re(epic, r"(deployment|rollout).*(authorization|authorized)|gate.*(merge|deployment|rollout)",
                "Epic Mode deployment/rollout gated on authorization (F4)")
    contains_re(epic, r"auto-approve.*without\s+explicit\s+merge.*keep.*child\s+PRs\s+open",
                "Epic Mode default auto-approve keeps child PRs open (F4)")
    contains_re(epic, r"dependency\s+merge\s+order.*wait\s+for\s+user\s+merge",
                "Epic Mode waits for user merge instruction (F4)")
    contains_re(epic, r"sizing=tiny",
                "Epic Mode authorized merge honors verified sizing=tiny exemption (F4)")

check("F1: verified non-critical tiny council exemption in land and AGENTS.md", test_f1_tiny_council_exemption)
check("F2: tiny/epic canonical state initialization and completion cleanup", test_f2_tiny_epic_state_lifecycle)
check("F3: Epic Mode child coordinator-owned merging and gate propagation", test_f3_epic_child_merge_ownership_and_gates)
check("F4: Epic Mode coordinator merge and deployment authorization guardrail", test_f4_epic_coordinator_merge_deploy_guardrail)

# 8. Council Round 2 regression checks (F1-F3)
def test_r2_f1_epic_gate3_wait_vs_auto_approve_cleanup():
    epic = epic_contract()
    require("or before Gate 3 confirmation" not in epic,
            "Epic Mode Step 5 must not lump Gate 3 wait into auto-approve state removal")
    contains_re(
        epic,
        r"auto-approve:\s*true.*without\s+explicit\s+merge/deploy\s+authorization.*"
        r"remove\s+`?oneshot-state\.md`?.*runtime-resources/<run-id>/.*completed\s+run",
        "Epic Mode Step 5 auto-approve Keep-PR-open completed cleanup (R2 F1)",
    )
    contains_re(
        epic,
        r"Interactive\s*\(non-`?auto-approve`?\)\s*run\s+awaiting\s+Gate\s*3\s+confirmation.*"
        r"Preserve\s+`?oneshot-state\.md`?.*do\s+NOT\s+delete\s+state",
        "Epic Mode Step 5 interactive Gate 3 wait preserves oneshot-state.md (R2 F1)",
    )
    contains_re(
        epic,
        r"awaiting\s+Gate\s*3\s+confirmation.*once\s+the\s+user\s+either\s+chooses\s+Keep\s+PRs\s+open\s+or\s+completes\s+the\s+authorized\s+merge",
        "Epic Mode Step 5 defers state removal until Gate 3 resolves (R2 F1)",
    )

def test_r2_f2_epic_child_backlog_pr_lifecycle_and_thread():
    epic = epic_contract()
    state = section(oneshot, "## State Artifact")
    contains_re(
        epic,
        r"epic_child:\s*<id>\s+ticket=<ref\|local>\s+thread=<id\|none>\s+sizing=<tiny\|scoped\|oneshot>",
        "Epic Mode epic_child format includes thread=<id|none> (R2 F2)",
    )
    contains_re(
        state,
        r"epic_child:\s*<id>\s+ticket=<ref\|local>\s+thread=<id\|none>\s+sizing=<tiny\|scoped\|oneshot>",
        "State Artifact epic_child format includes thread=<id|none> (R2 F2)",
    )
    contains_re(
        epic,
        r"after\s+each\s+child\s+PR\s+merges.*`?land`?\s+Part\s*4\s+backlog\s+filing.*"
        r"##\s+Backlog.*`?backlog_tracker`?",
        "Epic Mode Step 5 runs land Part 4 backlog filing after each child merge (R2 F2)",
    )
    contains_re(
        epic,
        r"backlog_tracker.*dedup.*AGENTS\.md",
        "Epic Mode Step 5 child backlog filing honors dedup and AGENTS.md (R2 F2)",
    )
    contains_all(
        epic,
        ("link_pull_request", "link_pull_requests", "unwatch_pull_request"),
        "Epic Mode Step 5 T3 Code PR linking/unwatching (R2 F2)",
    )
    contains_re(
        epic,
        r"unwatch_pull_request.*before\s+handback,\s+stopping,\s+or\s+asking\s+Gate\s*3",
        "Epic Mode Step 5 unwatch_pull_request before handback/stop/Gate 3 (R2 F2)",
    )

def test_r2_f3_epic_coordinator_plan_approval_gate():
    epic = epic_contract()
    step2_match = re.search(r"^2\.\s.*?(?=^3\.\s)", epic, re.MULTILINE | re.DOTALL)
    require(step2_match is not None, "Epic Mode missing Step 2 block")
    step2 = step2_match.group(0)
    contains_re(
        step2,
        r"Coordinator\s+epic-plan\s+approval\s+gate.*non-`?auto-approve`?.*"
        r"dependency\s+order.*tiny.*scoped.*oneshot.*approval\s+before\s+launching\s+any\s+Step\s*3\s+child\s+thread",
        "Epic Mode Step 2 coordinator epic-plan approval gate before Step 3 (R2 F3)",
    )
    contains_re(
        step2,
        r"skip\s+this\s+approval\s+wait\s+under\s+`?auto-approve:\s*true`?",
        "Epic Mode Step 2 skips epic-plan approval wait under auto-approve: true (R2 F3)",
    )
    step3_match = re.search(r"^3\.\s.*?(?=^4\.\s)", epic, re.MULTILINE | re.DOTALL)
    require(step3_match is not None, "Epic Mode missing Step 3 block")
    step3 = step3_match.group(0)
    contains_re(
        step3,
        r"approves.*Step\s*2.*auto-approve:\s*true.*Gate\s*1\s*/\s*2.*Gate\s*3.*Keep\s+PR\s+open",
        "Epic Mode Step 3 propagates Gate 1/2 after Step 2 approval and locks Gate 3 (R2 F3)",
    )

# Issue 97: approved sizing=oneshot children need the literal trigger in interactive epics too.
def test_issue_97_auto_approve_trigger():
    for name, text in (
        ("epic-orchestrate Coordinator Contract", epic_contract()),
        ("oneshot Epic Mode fallback", section(oneshot, "## Epic Mode")),
    ):
        contains_re(text, r"approved\s+`sizing=oneshot`\s+child\s+prompt[^\n]*`auto-approve: true`"
                          r"|`auto-approve: true`[^\n]*approved\s+`sizing=oneshot`\s+child\s+prompt",
                    f"{name} literal trigger (issue 97)")
        contains_re(text, r"in\s+interactive\s+epics\s+too", f"{name} interactive epics (issue 97)")
        contains_re(text, r"never\s+authorizes\s+a\s+merge\s+or\s+deployment",
                    f"{name} trigger is not merge authority (issue 97)")
        contains_re(text, r"Gate\s*3[^\n]*locked\s+to\s+Keep\s+PR\s+open",
                    f"{name} child Gate 3 stays locked (issue 97)")
    # The prompt template holds "## " lines of its own, so cut by the numbered headings.
    templates = read("skills/epic-orchestrate/references/templates.md")
    prompt = templates.split("\n## 4. Child Worktree Thread Prompt Contract\n")[1].split("\n## 5. ")[0]
    require("\nauto-approve: true\n" in prompt, "child prompt template misses the literal trigger line")

# The standalone fallback in oneshot keeps the same guardrails in short form.
def test_standalone_fallback_guardrails():
    fallback = oneshot.split("\n### Standalone fallback\n")[1].split("\n## ")[0]
    contains_all(fallback, (
        "epic_ticket:", "epic_child:", "thread=<id>", "`risk_tier`", "`[confidential]`",
        "link_pull_request", "link_pull_requests", "unwatch_pull_request", "oneshot-state.md",
        "`sizing=tiny` exemption", "PR URL, head SHA, verification/council evidence, and blockers",
    ), "oneshot standalone fallback")
    for pattern in (
        r"wait\s+for\s+explicit\s+user\s+approval\s+before\s+launching\s+any\s+child\s+thread",
        r"do\s+not\s+force\s+full\s+`oneshot`",
        r"never\s+merge\s+directly\s+to\s+the\s+default\s+branch",
        r"explicit\s+user\s+merge\s+authorization",
        r"`auto-approve:\s*true`\s+alone\s+keeps\s+all\s+child\s+PRs\s+open",
        r"one\s+PR\s+at\s+a\s+time\s+in\s+dependency\s+order",
        r"release,\s+deployment,\s+rollout\s+and\s+install\s+steps\s+each\s+need\s+their\s+own\s+explicit\s+user\s+authorization",
        r"`land`\s+Part\s*4\s+backlog\s+filing\s+after\s+each\s+merge",
        r"final\s+integrated\s+verification",
        r"close\s+it\s+only\s+once\s+every\s+child\s+PR\s+has\s+merged",
        r"preserve\s+`oneshot-state\.md`\s+while\s+awaiting\s+Gate\s*3",
    ):
        contains_re(fallback, pattern, "oneshot standalone fallback")

check("oneshot standalone fallback keeps the Epic Mode guardrails", test_standalone_fallback_guardrails)
check("Issue 97: auto-approve trigger reaches approved sizing=oneshot children", test_issue_97_auto_approve_trigger)
check("R2 F1: Epic Mode Step 5 splits auto-approve completion from interactive Gate 3 wait", test_r2_f1_epic_gate3_wait_vs_auto_approve_cleanup)
check("R2 F2: Epic Mode Step 5 child backlog filing, T3 PR lifecycle, and thread= tracking", test_r2_f2_epic_child_backlog_pr_lifecycle_and_thread)
check("R2 F3: Epic Mode Step 2 coordinator epic-plan approval gate before Step 3", test_r2_f3_epic_coordinator_plan_approval_gate)

# 9. No emdash (U+2014) anywhere in checked files
def test_no_emdash():
    files = (
        "skills/oneshot/SKILL.md",
        "skills/epic-orchestrate/SKILL.md",
        "skills/land/SKILL.md",
        "AGENTS.md",
        "install.sh",
        "README.md",
        "test/oneshot-epic-mode.sh",
    )
    offenders = []
    for rel in files:
        text = read(rel)
        if "\u2014" in text:
            offenders.append(rel)
    require(not offenders, f"emdash (U+2014) found in: {', '.join(offenders)}")

check("no emdash (U+2014) in target files", test_no_emdash)

print(f"\nSUMMARY: {len(failures)} failed")
if failures:
    sys.exit(1)
PY
