#!/usr/bin/env bash
# kaiba, babysit and oneshot: standalone operation, epic rules, and agreement of every
# documented epic-gate command, event and document with contracts/epic/v1.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/epic-skills.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

python3 - "$ROOT" "$WORK" <<'PY'
from pathlib import Path
import json
import os
import re
import shlex
import subprocess
import sys

root, work = Path(sys.argv[1]), Path(sys.argv[2])
failures = 0


def check(fn):
    global failures
    try:
        fn()
        print(f"PASS: {fn.__doc__}")
    except (AssertionError, ValueError, KeyError) as exc:
        failures += 1
        print(f"FAIL: {fn.__doc__}: {type(exc).__name__}: {exc}")


def require(condition, message):
    if not condition:
        raise AssertionError(message)


def has(text, *patterns):
    for pattern in patterns:
        require(re.search(pattern, text, re.I), f"missing {pattern!r}")


def lines_outside_fences(text):
    """Yields (offset, line). A heading inside a code fence is not a heading."""
    fence, offset = None, 0
    for line in text.splitlines(keepends=True):
        mark = re.match(r"\s*(```+)", line)
        if mark and fence is None:
            fence = mark[1]
        elif mark and line.strip() == fence:
            fence = None
        elif fence is None:
            yield offset, line
        offset += len(line)


def section(text, heading):
    level = len(heading.split()[0])
    start = end = None
    for offset, line in lines_outside_fences(text):
        if start is None:
            if line.strip() == heading:
                start = offset
        elif re.match(rf"#{{1,{level}}} ", line):
            end = offset
            break
    require(start is not None, f"missing heading {heading!r}")
    return text[start:end]


def fences(text, language):
    return re.findall(rf"^[ \t]*```{language}\n(.*?)^[ \t]*```[ \t]*$", text, re.M | re.S)


paths = {
    "epic": "skills/kaiba/SKILL.md",
    "epic-ref": "skills/kaiba/references/templates.md",
    "babysit": "skills/babysit/SKILL.md",
    "babysit-ref": "skills/babysit/references/commands-and-templates.md",
}
docs = {name: (root / path).read_text(encoding="utf-8") for name, path in paths.items()}
oneshot = (root / "skills/oneshot/SKILL.md").read_text(encoding="utf-8")
verify = (root / "skills/verify/SKILL.md").read_text(encoding="utf-8")
agents = (root / "AGENTS.md").read_text(encoding="utf-8")
oneshot_epic = section(oneshot, "## Epic Mode")
contract = (root / "contracts/epic/v1/README.md").read_text(encoding="utf-8")
fixture = root / "contracts/epic/v1/fixtures/example-app-42"
epic, epic_ref, babysit, babysit_ref = docs.values()

# --- The contract, read from its own tables ---

gate_section = section(contract, "## 3. `epic-gate`")
flags = {}
for row in gate_section.splitlines():
    if not row.startswith("| `"):
        continue
    for signature in re.findall(r"`([^`]+)`", row.split(" | ")[0]):
        words = signature.split()
        name = " ".join(words[:2]) if len(words) > 1 and re.fullmatch(r"[a-z]+", words[1]) else words[0]
        flags.setdefault(name, set()).update(re.findall(r"--[a-z-]+", signature))
event_section = section(contract, "### 2.1 Event")
paired = re.search(r"\| `kind`, paired \| `([^`]+)`", event_section)[1].split()
single = re.search(r"\| `kind`, single \| `([^`]+)`", event_section)[1].split()
kinds = {f"{p}.{s}" for p in paired for s in ("started", "finished")} | set(single)
actors = set(re.search(r"\| `actor`, `target` \| `([^`]+)`", event_section)[1].split()) - {"child:<issue-key>"}
classes = {c: "a repo" in scope for c, scope in
           re.findall(r"^\| `([a-z-]+)` \| (null|a repo, required) \|", section(contract, "### 2.5 Lease"), re.M)}
reasons = set(re.search(r"^\| Change `reason` \| `([^`]+)`", section(contract, "### 2.6 GPU claim"), re.M)[1].split())
state_section = section(contract, "### 2.2 State")
node_status = set(re.search(r"\| Node `status` \| `([^`]+)`", state_section)[1].split())
severities = set(re.search(r"\| `severity` \| `([^`]+)`", event_section)[1].split())
edge_kind = set(re.search(r"\| Edge `kind` \| `([^`]+)`", state_section)[1].split())
node_type = set(re.search(r"\| Node `type` \| `([^`]+)`", state_section)[1].split())


def t_contract_parsed():
    """the contract tables were parsed"""
    require({"event emit", "hazard emit", "handoff write", "pre-council", "pre-merge", "closeout",
             "lease acquire", "lease release", "lease list", "lease reap", "summary publish",
             "tmp init", "tmp cleanup", "gpu status", "gpu use", "gpu change", "gpu release",
             "run", "cpu status", "cpu set", "cpu guard", "start", "procs list", "procs stop", "procs sweep"}
            <= set(flags), f"commands: {sorted(flags)}")
    require("--allow-zero-ci" in flags["pre-merge"] and "--ttl-min" in flags["lease acquire"], "flags")
    target = {"--pool", "--target", "--owner", "--epic"}
    require(flags["gpu status"] == set() and flags["gpu release"] == target
            and flags["gpu use"] == target | {"--need", "--ttl-min"}
            and flags["gpu change"] == target | {"--reason", "--note", "--ttl-min"}, "gpu flags")
    require(len(kinds) == 35, f"{len(kinds)} event kinds")
    require(classes == {"emulators": False, "heavy-tmp-db": False,
                        "repo-release": True, "repo-migration": True}, f"classes: {classes}")


def commands(text):
    """Every epic-gate call in the bash fences, as a list of words."""
    for block in fences(text, "bash"):
        for line in block.replace("\\\n", " ").splitlines():
            line = re.sub(r'^path="\$\((.*?) \| jq.*$', r"\1", line.strip())
            if line.startswith("epic-gate "):
                yield shlex.split(line, comments=True)[1:]


def command_name(words):
    two = " ".join(words[:2])
    return two if two in flags else words[0]


def t_commands():
    """every documented epic-gate command uses only commands, flags and values of the contract"""
    seen = set()
    callers = {**docs, "verify": verify}
    for name, text in callers.items():
        for words in commands(text):
            command = command_name(words)
            if command in ("run", "start"):  # what follows is the command of the job
                require("--" in words[1:-1], f"{name}: {command} without a command: {words}")
                words = words[: words.index("--")]
            require(command in flags, f"{name}: unknown command {words[:2]}")
            seen.add(command)
            used = {w for w in words if w.startswith("--")}
            require(used <= flags[command], f"{name}: {command}: unknown flags {used - flags[command]}")
            option = {w: words[i + 1] for i, w in enumerate(words[:-1]) if w.startswith("--")}
            if command == "event emit":
                require({"--epic", "--kind", "--actor", "--summary"} <= used, f"{name}: {words}")
                require(option["--kind"] in kinds, f"{name}: kind {option['--kind']}")
                for flag in ("--actor", "--target"):
                    who = option.get(flag, "coordinator")
                    require(who in actors or who.startswith("child:"), f"{name}: {flag} {who}")
                require(option.get("--severity", "info") in severities, f"{name}: severity")
                require("--status" not in used or
                        ("--node" in used and option["--status"] in node_status), f"{name}: --status")
                patch = json.loads(option.get("--patch", "{}"))
                require(set(patch) <= {"epic", "nodes", "edges"}, f"{name}: patch keys {set(patch)}")
                for node in patch.get("nodes", {}).values():
                    require(node.get("status", "running") in node_status, f"{name}: {node}")
                    require(node.get("type", "issue") in node_type, f"{name}: {node}")
                    require("type" not in node or {"label", "status"} <= set(node), f"{name}: {node}")
                if option["--kind"] == "epic.started":
                    require({"title", "repo", "issue", "url", "status", "phase", "provenance"}
                            <= set(patch["epic"]), f"{name}: epic.started misses required fields")
                json.loads(option.get("--data", "{}"))
            if command == "hazard emit":
                require("--resolve" in used or {"--category", "--severity", "--summary"} <= used, f"{name}: {words}")
                require(option.get("--severity", "info") in severities, f"{name}: hazard severity")
            if command in ("lease acquire", "lease release"):
                require(words[2] in classes, f"{name}: lease class {words[2]}")
                require(("--scope" in used) == classes[words[2]], f"{name}: scope of {words[2]}")
                require("--owner" in used, f"{name}: {command} without --owner")
            if command == "gpu change":
                require(option.get("--reason", "wedged").strip("<>").split("|")[0] in reasons, f"{name}: {words}")
            required = {"pre-merge": {"--repo", "--pr", "--head", "--owner"},
                        "pre-council": {"--repo-dir", "--head"},
                        "handoff write": {"--epic", "--issue", "--input"},
                        "summary publish": {"--epic", "--input"},
                        "tmp init": {"--epic", "--issue"},
                        "tmp cleanup": {"--epic"}, "closeout": {"--epic"},
                        "gpu use": {"--pool", "--target", "--owner"},
                        "gpu change": {"--pool", "--target", "--owner", "--reason", "--note"},
                        "gpu release": {"--pool", "--target", "--owner"}, "run": {"--class"}}.get(command, set())
            require(required <= used, f"{name}: {command} misses {required - used}")
    require(seen >= set(flags) - {"import-github"}, f"undocumented: {set(flags) - seen}")
    inline = re.findall(r"`epic-gate ([^`]+)`", "\n".join(callers.values()))
    for text in inline:
        words = text.split()
        command = command_name(words)
        require(command in flags, f"inline: epic-gate {text}")
        used = set(re.findall(r"--[a-z-]+", text.partition(" -- ")[0]))
        require(used <= flags[command], f"inline: epic-gate {text}")


def fold_patch(target, patch):
    if not isinstance(patch, dict):
        return patch
    result = dict(target) if isinstance(target, dict) else {}
    for key, value in patch.items():
        if value is None:
            result.pop(key, None)
        else:
            result[key] = fold_patch(result.get(key), value)
    return result


SHA = re.compile(r"[0-9a-f]{40}")


def t_replay():
    """the documented events, folded in order, keep the state valid and never carry an old verdict"""
    state, seen, merged = {"epic": {}, "nodes": {}, "edges": {}}, [], []
    for words in commands(epic_ref):
        if words[:2] != ["event", "emit"]:
            continue
        option = {w: words[i + 1].replace("$key", "43") for i, w in enumerate(words[:-1]) if w.startswith("--")}
        kind = option["--kind"]
        if kind == "council.started":
            # An earlier round passed on another SHA. The new round must clear that verdict.
            state["nodes"]["issue:43"]["council"] = {"round": 1, "verdict": "PASS", "head_sha": "0" * 40}
        if "--status" in option:
            state = fold_patch(state, {"nodes": {option["--node"]: {"status": option["--status"]}}})
        state = fold_patch(state, json.loads(option.get("--patch", "{}")))
        seen.append(kind)
        if kind == "pr.opened":
            require(state["nodes"]["issue:43"]["pr"]["number"] == 51 or merged == [51],
                    "a second PR opens before the first has merged")
        if kind == "pr.merged":
            require(state["nodes"]["issue:43"]["status"] == "merged", "pr.merged does not end the issue")
            merged.append(state["nodes"]["issue:43"]["pr"]["number"])
        if kind == "council.started":
            require("verdict" not in state["nodes"]["issue:43"]["council"], "an old verdict survives council.started")
        for key, node in state["nodes"].items():
            require({"type", "label", "status"} <= set(node), f"{kind}: {key} is incomplete")
            require(node["type"] == key.split(":")[0], f"{kind}: {key} has type {node['type']}")
            if "pr" in node:
                require({"number", "url", "head_sha", "state"} <= set(node["pr"]), f"{kind}: incomplete pr")
                require(SHA.fullmatch(node["pr"]["head_sha"]), f"{kind}: head_sha")
            if "council" in node:
                require("round" in node["council"] and SHA.fullmatch(node["council"]["head_sha"]), f"{kind}: council")
        for key, edge in state["edges"].items():
            require(edge["kind"] in edge_kind and set(key.split("->")) <= set(state["nodes"]), f"{kind}: edge {key}")
    require(seen[0] == "epic.started", "the first event is not epic.started")
    require({"architect.finished", "pr.opened", "council.started", "council.finished", "pr.merged",
             "child.finished"} <= set(seen), f"seen: {seen}")
    require(merged == [51], f"merged: {merged}")
    node = state["nodes"]["issue:43"]
    require(node["status"] == "waiting" and node["pr"]["state"] == "open", "the second PR is not open")
    require(not {"council", "ci"} & set(node) and "merge_sha" not in node["pr"],
            "the second PR inherits evidence of the first")


def t_gpu_claims():
    """verify has the GPU claim rules and says that claims are not a security boundary"""
    has(verify, r"epic-gate gpu use", r"epic-gate gpu change", r"epic-gate gpu release",
        r"claims[^\n]*not a security boundary")
    has(verify, r"`gpu use` does not extend it", r"right before every unload, reload, restart or restore",
        r"on several cards, claim it on each")


ORDER = ["`emulators`", "`heavy-tmp-db`", "GPU workloads", "`repo-migration`", "`repo-release`"]


def t_waiting_rules():
    """one identity, the order, renewal, exit 4 and giving up: whole in verify, and the others point there"""
    rules = section(verify, "### Leases and claims")
    has(rules, r"in an epic `child:<key>` or `coordinator` with `--epic <epic-id>`, else your thread ID without `--epic`",
        r"at least every 5 minutes", r"exit 4[^\n]*never wait[^\n]*finish or release what the error names",
        r"all that comes later in the order than the first thing you still need", r"take it again in the order",
        r"give up[^\n]*`epic-gate lease release <class>[^\n]*`epic-gate gpu release`",
        r"`--need` is the total of all your databases", r"`TMPDIR` on another file system needs no lease",
        r"GPU workloads by card and then name")
    for name, text in (("verify", rules), ("contract", section(contract, "### 2.7 Wait"))):
        line = re.search(r"in\s+this\s+order: (.+?)\.", text, re.S)
        require(line, f"{name}: no order")
        at = [line[1].find(item) for item in ORDER]
        require(-1 not in at and at == sorted(at), f"{name}: order {line[1]!r}")
    calls = re.findall(r"epic-gate (?:lease (?:acquire|release)|gpu (?:use|change|release)) [^`\n]*", verify)
    require(len(calls) >= 6, f"verify: {len(calls)} calls")
    for call in calls:
        require("--owner <owner> [--epic <epic-id>]" in call, f"verify: another identity in {call!r}")
    require("<thread id>" not in verify.lower(), "verify: an example with the thread ID only")
    line = next(l for l in agents.splitlines() if l.startswith("- Emulators:"))
    has(line, r"exit 3 = wait", r"exit 4 = finish or release, never wait", r"one identity", r"fixed order", r"`verify`")
    leases = section(babysit, "### Shared-resource leases")
    has(leases, r"`verify`", r"renew", r"`emu-pool`[^\n]*no second lease", r"exit 4[^\n]*never wait")
    has(babysit, r"exit codes:[^\n]*\b4 ")
    has(section(epic, "## `epic-gate`"), r"\| 3 \|[^\n]*every 5 minutes", r"\| 4 \|[^\n]*finish or release[^\n]*never wait")
    has(section(epic_ref, "### Shared resources"), r"give up a wait", r"exit 4[^\n]*never wait")


def t_cpu_threads():
    """every seat and skill that starts tests or builds sends them through the queue, by the rules in verify"""
    rules = section(verify, "### CPU threads")
    table = section(contract, "### 2.8 CPU job")
    kinds = set(re.findall(r"^\| `([a-z0-9]+)` \| \d+ \| \d+ \| \d+ \|$", table, re.M))
    require(kinds == {"unit", "e2e", "build", "emulator"}, f"classes: {kinds}")
    require(set(re.findall(r"epic-gate run --class ([a-z0-9]+)", rules)) == kinds, "verify: an example of each class")
    has(rules, r"your place is kept", r"exit 75", r"never work around it", r"adb start-server",
        r"leases and claims come first")
    has(section(verify, "### Leases and claims"), r"and CPU threads last")
    for text in (agents, epic, epic_ref, babysit):
        has(text, r"epic-gate run")
    for seat in ("tester", "implementer", "implementer-deep"):
        has((root / f"agents/{seat}.md").read_text(encoding="utf-8"), r"`epic-gate run`[^\n]*`verify`")


def t_child_order():
    """children: PR, CI, council, handoff, then cleanup; keep-open runs never close the epic"""
    phase = section(epic, "## Phase 3: Wave Execution")
    order = [phase.index(key) for key in ("opens the PR", "gets CI green", "`epic-gate pre-council`",
                                          "`council.started`", "`epic-gate handoff write`",
                                          "`epic-gate tmp cleanup`", "`child.finished`")]
    require(order == sorted(order), f"order in Phase 3: {order}")
    child = section(epic_ref, "## 4. Child Worktree Thread Prompt Contract")
    has(child, r"`epic-gate handoff write`, `epic-gate tmp cleanup`, `child\.finished`", r"`\"verdict\":null`",
        r"`epic-gate` executable: `<absolute path", r"`pr\.opened` with `pr` = `number`, `url`, `head_sha`")
    # Every copy of the moved-HEAD rule has the same order: verify, push, CI, (gate), review.
    rules = {
        "epic": next(l for l in phase.splitlines() if l.startswith("**A moved HEAD voids")),
        "epic-ref": next(l for l in child.splitlines() if "every push repeats the sequence" in l),
        "babysit": next(l for l in babysit.splitlines() if "**Conflict or `BEHIND`:**" in l),
        "babysit-ref": next(l for l in babysit_ref.splitlines() if "On merge conflicts or `BEHIND`" in l),
    }
    for name, rule in rules.items():
        steps = ["verif", " push", "CI green"] + (["pre-council"] if name.startswith("epic") else []) + ["fresh"]
        at = rule.index("order: ") if "order: " in rule else rule.index("verif") if name == "epic-ref" else \
            rule.index("owning thread")
        for step in steps:
            found = rule.find(step if step != "fresh" else "fresh council" if name.startswith("epic") else "fresh review", at)
            require(found >= at, f"{name}: {step!r} is missing or out of order")
            at = found
    for text in (section(epic, "## Coordinator Contract"), section(oneshot, "### Standalone fallback")):
        has(text, r"only the (child )?PR whose turn (it )?is", r"only when it conflicts, is `BEHIND`, or depends on what")
    for text in (section(epic, "## Core Laws"), child, section(oneshot, "### Standalone fallback")):
        has(text, r"second (opens )?only after the (first|coordinator) has merged")
    closeout = section(epic, "## Phase 7: Closeout")
    has(closeout, r"when PRs stay open.*cancel the watchdog.*tmp cleanup")
    has(closeout, r"when PRs stay open.*none of the steps below apply.*leave the ticket open")
    has(section(epic, "## Phase 4: Watch, Merge, Advance"), r"every rebase costs a fresh council round")


def t_authorization():
    """merge, release and deploy each need their own authorization"""
    has(section(epic, "## Coordinator Contract"), r"permission to merge never covers a release PR")
    has(section(epic, "## Phase 5: Release and Rollout (when authorized)"), r"only when the user explicitly authorized a release")
    section(epic, "## Phase 6: Deploy and Acceptance (when authorized)")
    has(section(babysit, "## Core Laws"), r"permission to merge never covers a release or a deployment")
    has(section(babysit, "### 2. Package release (when authorized)"), r"only when the user explicitly authorized a release")
    prompt = section(babysit_ref, "## 4. Child-Thread Launch Prompt Template")
    has(prompt, r"never authorizes a merge, release or deployment", r"keep PR open \(merge not authorized\)",
        r"self-merge \(independent repo, merge explicitly authorized\)", r"run the merge gate")
    require("full auto" not in prompt.lower(), "the child prompt claims full auto")


def t_merge_holder():
    """acquire, pre-merge and release name the same lease holder, in the same order"""
    for name in ("epic-ref", "babysit-ref"):
        block = next(b for b in fences(docs[name], "bash") if "epic-gate pre-merge" in b)
        steps = [line for line in block.splitlines() if line.strip()]
        order = [next((i for i, line in enumerate(steps) if key in line), None)
                 for key in ("lease acquire repo-release", "pre-merge", "gh pr merge", "lease release repo-release")]
        require(None not in order and order == sorted(order), f"{name}: order {order}")
        value = lambda line, flags: (re.search(rf"--(?:{flags}) (\S+)", line) or [None, None])[1]
        holders = {(value(steps[i], "owner"), value(steps[i], "epic"), value(steps[i], "scope|repo"))
                   for i in (order[0], order[1], order[3])}
        require(len(holders) == 1, f"{name}: holders {holders}")
        require("--match-head-commit" in steps[order[2]], f"{name}: merge without a head lock")


def t_boundaries():
    """kaiba calls epic-gate at every boundary and acts on each exit code"""
    boundary = section(epic, "### Boundary map")
    for command in set(flags) - {"import-github", "lease list"}:
        require(f"epic-gate {command}" in boundary, f"boundary map misses {command}")
    gate = section(epic, "## `epic-gate`")
    for code in re.findall(r"^\| (\d) \|", gate_section, re.M):
        require(re.search(rf"^\| {code} \|", gate, re.M), f"exit code {code}")
    for kind in set(re.findall(r"`((?:epic|child|wave|council|pr|scout|architect|deploy|acceptance)\.[a-z]+)`", epic)):
        require(kind in kinds, f"unknown event kind {kind}")


# The fields that the contract allows to be null, and the values it fixes.
NULLABLE = {"thread_url", "council", "url", "safety_tag", "final_sha", "closed_at", "unit", "issue",
            "merge_sha", "council_rounds", "checked_at", "width", "height"}
ENUMS = {"handoff.status": {"ready", "blocked", "interrupted"}, "summary.status": {"shipped", "partial", "aborted"},
         "summary.kpis[].tone": {"neutral", "good", "warn", "bad"},
         "summary.deltas[].better": {"lower", "higher", "neutral"},
         "summary.health[].status": {"ok", "down", "unknown"}, "summary.showcase[].theme": {"light", "dark", "any"},
         "summary.merged_prs[].ci": {"pending", "passed", "failed", "none"},
         "handoff.prs[].ci.state": {"pending", "passed", "failed", "none"}}


def same_keys(document, golden, where):
    leaf = where.rsplit(".", 1)[-1]
    if document is None:
        require(leaf in NULLABLE and where not in ("handoff.issue", "handoff.prs[].url", "summary.merged_prs[].url"),
                f"{where} may not be null")
        return
    if golden is not None:
        require(type(document) is type(golden), f"{where}: type")
    require(where not in ENUMS or document in ENUMS[where], f"{where}: {document}")
    if leaf in ("head_sha", "merge_sha", "final_sha"):
        require(SHA.fullmatch(document), f"{where}: {document}")
    if leaf == "sha256":
        require(re.fullmatch(r"[0-9a-f]{64}", document), f"{where}: {document}")
    if isinstance(document, dict):
        require(set(document) == set(golden), f"{where}: {set(document) ^ set(golden)}")
        for key in document:
            same_keys(document[key], golden[key], f"{where}.{key}") if golden else None
    elif isinstance(document, list) and document and golden:
        for item in document:
            same_keys(item, golden[0], f"{where}[]") if isinstance(item, dict) else None


def t_documents():
    """the handoff and executive summary examples have exactly the fields of the golden fixtures"""
    examples = [json.loads(block) for block in fences(epic_ref, "json")]
    handoff = next(e for e in examples if "prs" in e)
    summary = next(e for e in examples if "kpis" in e)
    same_keys(handoff, json.loads((fixture / "handoffs/43.json").read_text()), "handoff")
    same_keys(summary, json.loads((fixture / "summary/executive-summary.json").read_text()), "summary")
    require(len(handoff["prs"]) <= 2, "more than 2 PRs")
    require({s["asset"] for s in summary["showcase"]} <= {a["name"] for a in summary["assets"]}, "assets")


def t_epic_rules():
    """2-PR cap, no permission tokens, child autonomy, role names, required templates"""
    laws = section(epic, "## Core Laws")
    has(laws, r"max 2 PRs per child thread", r"no permission tokens\.\*\* never issue, request, pass or check one")
    child = section(epic_ref, "## 4. Child Worktree Thread Prompt Contract")
    has(child, r"max 2 PRs", r"never open a third", r"no permission tokens", r"never merge, release or deploy",
        r"decide yourself whether to run full `oneshot` or individual `HARNESS\.md` roles")
    has(babysit, r"no permission tokens")
    has(oneshot_epic, r"max 2 PRs per child")
    contract_steps = section(epic, "## Coordinator Contract")
    has(contract_steps, r"the child decides", r"may size down only outside `T3`", r"cap of 2 PRs")
    for role in ("scout", "tester", "patch", "implementer", "implementer-deep",
                 "reviewer-a", "reviewer-b", "reviewer-c"):
        require(f"`{role}`" in contract_steps, f"role {role}")
    for role in ("driver", "designer", "planner"):
        require(f"`{role}`" in epic, f"role {role}")
    has(section(epic, "## Phase 0: Charter and Preflight"), r"capability preflight", r"gh auth status",
        r"git push --dry-run", r"deploy command", r"lease list")
    showcase = section(epic_ref, "## 6. Visual Executive Summary & Orchestration Graph (`html_render` Spec)")
    has(showcase, r"html_render", r"html_preview", r"hero card", r"headline KPI strip", r"orchestration SVG DAG",
        r"live ship & health footer")
    granted = re.compile(r"(?<!no )permission tokens?", re.I)
    for name, text in docs.items():
        for line in text.splitlines():
            require(not granted.search(line), f"{name}: {line.strip()}")


def t_session_titles():
    """AGENTS.md states the title rule once, and every skill that launches agents applies it"""
    rules = [line for line in agents.splitlines() if "`<role>: <subject>`" in line]
    require(len(rules) == 1, f"{len(rules)} title rules in AGENTS.md")
    for role in ("orchestrator", "implementer", "implementer-deep", "tester", "scout", "patch", "reviewer",
                 "designer", "planner"):
        require(f"`{role}`" in rules[0], f"title rule misses {role}")
    for tool in ("t3_thread_launch", "delegate_task", "create_threads"):
        require(f"`{tool}`" in rules[0], f"title rule misses {tool}")
    has(rules[0], r"lowercase role", r"own role", r"leave `generateTitle` unset")
    path1 = agents.split("1. **T3 Code orchestration tools available.**", 1)[1].split("\n2. ", 1)[0]
    has(path1, r"Envelope: `role`, `title`")

    skills = {name: (root / f"skills/{name}/SKILL.md").read_text(encoding="utf-8")
              for name in ("dispatch", "council", "oneshot", "kaiba", "babysit")}
    # A paragraph that gives the envelope of a launch also gives its title.
    for name, text in skills.items():
        for line in text.splitlines():
            if all(part in line for part in ("`delegate_task`", "fresh `clientRequestId`", "target: {")):
                require(re.search(r"`title[`:]", line), f"{name}: no title in {line[:90]!r}")
    has(skills["dispatch"], r"`title: \"designer: <subject>\"`")
    for name in ("dispatch", "council", "oneshot"):
        has(skills[name], r"`title: \"reviewer: <subject>\"`")
    has(section(epic, "## Coordinator Contract"), r"t3_thread_launch` with `title: \"implementer: #<issue> <subject>\"`")
    has(section(epic, "## Phase 1: Discovery"), r"`scout: <domain>`")
    has(oneshot_epic, r"`orchestrator: <epic title>`", r"`implementer: #<issue> <subject>`")
    has(babysit, r"`<role>: <subject>`")
    has(section(babysit_ref, "## 4. Child-Thread Launch Prompt Template"), r"`<role>: <subject>`")
    for heading, title in (("## 1. Discovery Scout Prompt", "scout: <Domain Name>"),
                           ("## 2. Lead Architect Synthesis Prompt", "planner: <Epic Title>"),
                           ("## 4. Child Worktree Thread Prompt Contract", "implementer: #<num> <subject>")):
        require(f"Title: `{title}`" in section(epic_ref, heading), f"{heading} has no title")


def t_orchestrator_record():
    """the coordinator names its thread, records it as the orchestrator, and a takeover replaces it"""
    phase = section(epic, "## Phase 0: Charter and Preflight")
    has(phase, r"`t3_thread_update`", r"`orchestrator: <epic title>`", r"`epic\.orchestrator_url`", r"`t3_thread_list`",
        r"`currentThreadId`")
    require(phase.index("t3_thread_update") < phase.index("Then emit `epic.started`"), "rename before epic.started")
    has(section(epic, "## Turn and Watchdog Discipline"), r"takes over", r"`epic\.orchestrator_url`")
    require("orchestrator_url?" in state_section, "the contract misses orchestrator_url")
    emitted = [json.loads(c[c.index("--patch") + 1]) for c in commands(epic_ref)
               if c[:2] == ["event", "emit"] and "--patch" in c]
    links = [patch["epic"]["orchestrator_url"] for patch in emitted if "orchestrator_url" in patch.get("epic", {})]
    require(len(links) == 2 and len(set(links)) == 2, f"epic.started and a takeover set it: {links}")


def t_kaiba_trigger():
    """the skill is called kaiba, and its description answers to that, to epics and to its former name"""
    require(re.search(r"^name: kaiba$", epic, re.M), "skill name")
    description = re.search(r"^description: (.+)$", epic, re.M)[1]
    has(description, r'"kaiba"', r'"use kaiba"', r'"orchestrate an epic"', r'"run an epic"',
        r'"create an epic and swarm it"', r'"curate an epic and work on it end-to-end"', r'"epic-orchestrate"',
        r"overhaul, refactor, redesign, or cross-repo initiative", r"oneshot Phase 0 sizes a request as epic")


def t_kaiba_liveness():
    """Phase 0 checks whether Kaiba runs, asks before starting it, and never blocks on it"""
    phase = section(epic, "## Phase 0: Charter and Preflight")
    checks = [block.strip() for block in fences(phase, "bash") if "/api/health" in block]
    require(checks == ['curl -sf --max-time 2 "http://127.0.0.1:${KAIBA_PORT:-3030}/api/health" >/dev/null 2>&1'],
            f"liveness check: {checks}")
    has(phase, r"never blocks the epic", r"\*\*Running:\*\* give the user the live URL",
        r"not running, interactive:\*\* ask the user", r"only after a yes: `systemctl --user start kaiba\.service`",
        r"`auto-approve: true`:\*\* start it only when the user authorized local service starts",
        r"note once that Kaiba mission control is offline and continue", r"`epic-gate` is installed: it still records the full history on disk")


def t_ttls():
    """TTLs: boot warning 45s, boot stall 3m, zero progress 10m, checkpoint before the 2nd PR"""
    ttl = section(epic, "### Child lifetime TTLs")
    has(ttl, r"\| boot warning, 45s \|", r"\| boot stall, 3m \|", r"\| zero progress, 10m \|",
        r"\| soft checkpoint \| before a child opens its 2nd PR", r"\| hard cap \| a 3rd PR")
    has(section(babysit, "### Every tick"), r"boot warning \(45s", r"boot stall \(3m", r"zero progress \(10m")


def t_turns():
    """the coordinator reads the epic files, reports only deltas and ends its turn at wave boundaries"""
    turns = section(epic, "## Turn and Watchdog Discipline")
    has(turns, r"each tick:\*\* read `state\.json` and `hazards\.jsonl`", r"report only deltas",
        r"nothing changed produces no message and no event", r"end the turn cleanly at every wave boundary",
        r"delivered only when it ends", r"never hold a turn open with `sleep`")
    has(section(epic, "## Phase 3: Wave Execution"), r"end the turn")
    has(section(babysit, "### Every tick"), r"report only deltas", r"produces no message")


def t_telemetry():
    """babysit gates on RAM, load, temp disk and Postgres, and treats unknown as unknown"""
    tiers = section(babysit, "### Host resource tiers")
    has(tiers, r"\*\*Green\*\*.*`< 75%`", r"\*\*Amber\*\*.*`75-79%`", r"\*\*Red\*\*.*`>= 80%`",
        r"pg_isready", r"unknown, never zero")
    probes = section(babysit_ref, "## 1. Host Resource & Runaway Process Probes")
    has(probes, r"free -h && uptime && nproc", r"df -P /tmp", r"pg_isready -q")


def t_standalone():
    """oneshot, babysit and kaiba each work when the other skills are absent"""
    fallback = section(oneshot, "### Standalone fallback")
    has(oneshot_epic, r"`\.\./kaiba/SKILL\.md` relative to this skill's directory",
        r"child thread that runs `oneshot` for an epic issue never enters Epic Mode")
    has(fallback, r"only when `kaiba` is not installed", r"approval gate", r"isolated worktree child thread",
        r"explicit user merge authorization", r"one PR at a time in dependency order",
        r"`land` Part 4 backlog filing", r"final integrated verification", r"never merge directly to the default branch",
        r"keeps all child PRs open")
    require("babysit" not in oneshot_epic, "oneshot Epic Mode depends on babysit")
    standalone = next(l for l in babysit.splitlines() if l.startswith("**Standalone usability:**"))
    has(standalone, r"no `oneshot-state\.md`", r"none of `kaiba`, `oneshot` or `epic-gate`")
    has(section(babysit, "## Modes"), r"standalone \(default\)", r"--epic <epic-id>")
    for name in ("babysit", "babysit-ref"):
        links = re.findall(r"\]\(([^)#]+)", docs[name]) + re.findall(r"`(\.\./(?!_harness|\.\.)[^`]+)`", docs[name])
        outside = [l for l in links if l.startswith("..")]
        require(not outside, f"{name} depends on {outside}")
    standalone = next(l for l in epic.splitlines() if l.startswith("**Standalone usability:**"))
    has(standalone, r"when `babysit` is not installed", r"when `oneshot` is not installed")
    for name in ("epic", "babysit"):
        has(docs[name], r"command -v epic-gate", r"only when the executable cannot be found")


def t_fallbacks():
    """every gate call in the templates has a plain-shell fallback"""
    commands_section = section(epic_ref, "## 7. `epic-gate` Commands and Plain-Shell Fallbacks")
    for heading in re.findall(r"^### .+$", commands_section, re.M):
        require("**Fallback:**" in section(commands_section, heading), f"{heading} has no fallback")
    has(section(babysit_ref, "## 6. Merge Gate"), r"### Plain-shell fallback")


def t_links():
    """relative links resolve inside skills/"""
    for name, path in paths.items():
        for link in re.findall(r"\]\(([^)#]+)", docs[name]):
            require(link.startswith("https://") or ((root / path).parent / link).is_file(), f"{name}: {link}")


def t_hygiene():
    """no model IDs, provider names, private paths or emdash"""
    model = re.compile(r"\b(gpt|gemini|claude|opus|sonnet|haiku|neon|helium|carbon|astra|luna|codex|"
                       r"opencode|antigravity|deepseek|qwen)\b|req/5h", re.I)
    for name, text in docs.items():
        for number, line in enumerate(text.splitlines(), 1):
            where = f"{paths[name]}:{number}"
            require(not model.search(line), f"{where}: model or provider name")
            require("\u2014" not in line, f"{where}: emdash")
            require(not re.search(r"/home/|/Users/|\.ts\.net|\b100\.\d+\.\d+\.\d+", line), f"{where}: private path")
    require("\u2014" not in oneshot, "oneshot: emdash")


# --- The fallback shell code, run for real ---

env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
env.update(HOME=str(work), GIT_CONFIG_NOSYSTEM="1", GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
           GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com")


def bash(script, cwd, **extra):
    return subprocess.run(["bash", "-c", script], cwd=cwd, env={**env, **extra}, text=True, capture_output=True)


def t_syntax():
    """every bash example parses"""
    for name, text in docs.items():
        for block in fences(text, "bash"):
            code = re.sub(r"<[a-z][a-z@:/ -]*>", "placeholder", block)
            result = subprocess.run(["bash", "-n"], input=code, text=True, capture_output=True)
            require(result.returncode == 0, f"{name}: {result.stderr}")


def make_repo():
    repo = work / "repo"
    result = bash('git init -q -b main "$REPO" && cd "$REPO" && git commit -q --allow-empty -m base && '
                  "git update-ref refs/remotes/origin/main HEAD && git switch -q -c feature && "
                  "echo one >file && git add file && git commit -q -m one", work, REPO=str(repo))
    require(result.returncode == 0, result.stderr)
    return repo


def t_pre_council():
    """the pre-council fallback passes a clean branch and stops each violation"""
    block = next(b for b in fences(epic_ref, "bash") if "pre_council()" in b)
    run = lambda setup="": bash(f'default=main; sha="$(git rev-parse HEAD)"; {setup}\n{block}', repo).returncode
    repo = make_repo()
    require(run() == 0, "clean branch")
    require(run("sha=0000000000000000000000000000000000000000") == 5, "moved HEAD")
    require(run("echo x >dirty") == 1, "dirty tree")
    (repo / "dirty").unlink()
    bash("git update-ref refs/remotes/origin/feature HEAD", repo)
    require(run("default=feature") == 1, "default branch")
    (repo / "file").write_text("a \u2014 b\n", encoding="utf-8")
    bash("git commit -qam dash", repo)
    require(run() == 1, "emdash")
    (repo / "file").write_text("a - b\n", encoding="utf-8")
    bash("git commit -qam plain", repo)
    require(run() == 0, "removed emdash")
    # The match comes first in a diff that is larger than a pipe buffer.
    (repo / "file").write_text("a \u2014 b\n" + "filler line\n" * 30000, encoding="utf-8")
    bash("git commit -qam big", repo)
    require(run("set -o pipefail") == 1, "emdash at the top of a large diff with pipefail")


def t_merge_fallback():
    """the merge fallback locks with one owner and stops a moved, blocked or evidence-free PR"""
    block = next(b for b in fences(babysit_ref, "bash") if "merge_lock()" in b)
    repo = work / "repo"
    lock = lambda owner, call: bash(f"owner={owner}\n{block}\n{call}", repo).returncode
    require(lock("one", "merge_lock") == 0, "first lock")
    require(lock("two", "merge_lock") == 3, "second lock")
    require(lock("two", "merge_unlock") != 0, "foreign unlock")
    require(lock("one", "merge_unlock") == 0, "own unlock")
    require(lock("two", "merge_lock && merge_unlock") == 0, "lock after release")
    good = {"state": "OPEN", "isDraft": False, "headRefOid": "abc", "mergeable": "MERGEABLE",
            "mergeStateStatus": "CLEAN", "body": "## Verification evidence\nok"}

    def pre_merge(**change):
        view = json.dumps({**good, **change})
        return bash(f'gh() {{ printf "%s" "$VIEW"; }}\nrepo=example/app pr=1 sha=abc owner=one\n{block}\npre_merge',
                    repo, VIEW=view).returncode

    require(pre_merge() == 0, "good PR")
    require(pre_merge(body="## Summary\nx\n## Test plan\n" + "evidence\n" * 9000) == 0, "large body")
    require(pre_merge(headRefOid="def") == 5, "moved head")
    for change in ({"state": "MERGED"}, {"isDraft": True}, {"mergeable": "CONFLICTING"},
                   {"mergeable": "UNKNOWN"}, {"mergeStateStatus": "BEHIND"},
                   {"mergeStateStatus": "UNSTABLE"}, {"mergeStateStatus": "UNKNOWN"}, {"body": "no evidence"},
                   {"body": None}):
        require(pre_merge(**change) == 1, str(change))


def t_pg_state():
    """the Postgres probe maps every pg_isready result, and a missing tool is unknown"""
    block = next(b for b in fences(babysit_ref, "bash") if "pg_state()" in b)
    for status, expected in ((0, "accepting"), (1, "rejecting"), (2, "no-response"), (3, "unknown")):
        out = bash(f"set -e\npg_isready() {{ return {status}; }}\n{block}", work).stdout.strip()
        require(out == expected, f"{status}: {out}")
    out = bash(f"command() {{ return 1; }}\n{block}", work).stdout.strip()
    require(out == "unknown", f"missing tool: {out}")


for test in (t_contract_parsed, t_commands, t_gpu_claims, t_waiting_rules, t_cpu_threads, t_replay, t_child_order,
             t_authorization, t_merge_holder, t_boundaries, t_documents, t_epic_rules, t_session_titles, t_orchestrator_record,
             t_kaiba_trigger, t_kaiba_liveness, t_ttls,
             t_turns, t_telemetry, t_standalone, t_fallbacks, t_links, t_hygiene, t_syntax, t_pre_council,
             t_merge_fallback, t_pg_state):
    check(test)

print(f"\nSUMMARY: {failures} failed")
sys.exit(1 if failures else 0)
PY
